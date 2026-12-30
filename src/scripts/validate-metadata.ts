import Ajv, { ErrorObject } from "ajv";
import addFormats from "ajv-formats";
import * as fs from "fs/promises";
// @ts-expect-error - no types available
import { parse } from "json-source-map";
import { visit } from "jsonc-parser";

import { getChain } from "./blockchain";
import merkleProtocols from "./config/merkle-protocols.json";
import merkleTokens from "./config/merkle-tokens.json";
import * as github from "./github";
import * as messages from "./messages";
import { accountsInOtherLists, accountsInOwnList, accountsOf } from "./other-merkle-lists";
import { getSchema } from "./schemas";
import { Entity } from "./validate-fs";
import { validateMerkleTargets } from "./validate-merkle-targets";
import { validateSubaccounts } from "./validate-subaccounts";

type MerkleProtocols = { protocol: string; ids: string[] }[];
type MerkleChain = {
    chainId: number;
    account?: string;
    protocols: MerkleProtocols;
    subaccounts?: { account: string; protocols: MerkleProtocols }[];
};
// `further` names the chains beside the configured one where a protocol is open.
const protocolRules: Record<
    string,
    { requiresIds: boolean; further?: Record<string, { allowedIds?: string[] }> }
> = merkleProtocols;

/** A further chain needs a token table, and test networks don't mix with main ones. */
const isOpenChain = (chainId: number) =>
    Object.hasOwn(merkleTokens, chainId) &&
    Boolean(getChain(chainId).testnet) === Boolean(getChain().testnet);

/** The strategy's account on a chain, then its subaccounts there, each with its place in the file. */
const accountsOn = (
    { chainId, account, protocols, subaccounts = [] }: MerkleChain,
    index: number,
) => [
    { chainId, path: `/chains/${index}`, isSubaccount: false, account, protocols },
    ...subaccounts.map((entry, subIndex) => ({
        chainId,
        path: `/chains/${index}/subaccounts/${subIndex}`,
        isSubaccount: true,
        ...entry,
    })),
];

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const normalizeErrors = (error: ErrorObject, lineMap: any) => {
    const { instancePath, message, params } = error;
    const propertyName = error.propertyName ?? params.propertyName ?? params.additionalProperty;
    const allowedValues = params?.allowedValues ? `: ${params.allowedValues.join(", ")}` : "";
    const propertyPath =
        typeof propertyName === "string"
            ? `${instancePath}/${propertyName.replace(/~/g, "~0").replace(/\//g, "~1")}`
            : undefined;
    const line =
        (propertyPath ? lineMap[propertyPath]?.key?.line : undefined) ??
        lineMap[instancePath]?.value?.line ??
        0;
    const capMessage = message && message.charAt(0).toUpperCase() + message.slice(1);

    return {
        line: line + 1,
        message: `${capMessage}${allowedValues}`,
    };
};

export async function validateMetadata({ entityType, entityId, metadata: metadataPath }: Entity) {
    if (!metadataPath) {
        return;
    }

    const schema = getSchema(entityType);
    const metadataContent = await fs.readFile(metadataPath, "utf8");
    let metadata: unknown;
    let lineMap: ReturnType<typeof parse>["pointers"];

    try {
        metadata = JSON.parse(metadataContent);
        const objects: Set<string>[] = [];
        visit(metadataContent, {
            onObjectBegin: () => {
                objects.push(new Set());
            },
            onObjectProperty: (key) => {
                const keys = objects.at(-1)!;
                if (keys.has(key)) {
                    throw new SyntaxError(`Duplicate JSON key: ${key}`);
                }

                keys.add(key);
            },
            onObjectEnd: () => {
                objects.pop();
            },
        });
        ({ pointers: lineMap } = parse(metadataContent));
    } catch {
        await github.addComment(messages.invalidInfoJson());

        throw new Error("The `info.json` file is not valid JSON");
    }

    const ajv = new Ajv({ allErrors: true });
    addFormats(ajv);

    const schemaValid = ajv.validate(schema, metadata);
    const validationErrors: ErrorObject[] = [...(ajv.errors ?? [])];

    if (schemaValid && entityType === "merkle-adapters") {
        const { chains } = metadata as { chains: MerkleChain[] };
        const report = (keyword: string, instancePath: string, message: string) =>
            validationErrors.push({ keyword, instancePath, schemaPath: "", params: {}, message });
        const homeId = +github.getInput("chain-id", { required: true });
        if (!chains.some(({ chainId }) => chainId === homeId)) {
            report("activeChain", "/chains", `must include the configured chain ${homeId}`);
        }

        // The newest list is applied to the past too, so an account that leaves it is missing there.
        const named = accountsOf(chains);
        for (const kept of (await accountsInOwnList(entityId)) ?? []) {
            if (!named.includes(kept)) {
                const [chainId, account] = kept.split(":");
                report(
                    "keptAccount",
                    "/chains",
                    `must keep account ${account} on chain ${chainId}`,
                );
            }
        }

        const takenAccounts = named.length ? await accountsInOtherLists(entityId) : undefined;
        const seenChains = new Set<number>();
        for (const [chainIndex, chain] of chains.entries()) {
            const { chainId } = chain;
            const chainPath = `/chains/${chainIndex}`;
            const further = chainId !== homeId;
            if (seenChains.has(chainId)) {
                report("uniqueChain", `${chainPath}/chainId`, "must not repeat a chain ID");
            }

            seenChains.add(chainId);

            if (further && !isOpenChain(chainId)) {
                report("openChain", `${chainPath}/chainId`, `chain ${chainId} is not supported`);
                continue;
            }

            if (further && !chain.account) {
                report(
                    "furtherAccount",
                    chainPath,
                    `must name the strategy's account on chain ${chainId}`,
                );
            }

            const seenAccounts = new Set<string>();
            for (const { path, isSubaccount, account, protocols } of accountsOn(
                chain,
                chainIndex,
            )) {
                const accountKey = `${chainId}:${account?.toLowerCase()}`;
                if (account && !further && !isSubaccount) {
                    report(
                        "homeAccount",
                        `${path}/account`,
                        `must not name an account on the configured chain ${homeId}`,
                    );
                } else if (account && seenAccounts.has(accountKey)) {
                    report(
                        "uniqueAccount",
                        `${path}/account`,
                        `must not repeat an account on chain ${chainId}`,
                    );
                } else if (account && !takenAccounts) {
                    report(
                        "uniqueAccount",
                        `${path}/account`,
                        "could not be compared with the other lists",
                    );
                } else if (account && takenAccounts?.has(accountKey)) {
                    report(
                        "uniqueAccount",
                        `${path}/account`,
                        `is already named by another list for chain ${chainId}`,
                    );
                }

                seenAccounts.add(accountKey);

                const seenProtocols = new Set<string>();
                for (const [index, { protocol, ids }] of protocols.entries()) {
                    const entryPath = `${path}/protocols/${index}`;
                    if (seenProtocols.has(protocol)) {
                        report(
                            "uniqueProtocol",
                            `${entryPath}/protocol`,
                            "must not repeat a portfolio protocol",
                        );
                    }

                    seenProtocols.add(protocol);

                    const open = further ? protocolRules[protocol].further?.[chainId] : {};
                    const notOpen = `is not supported on chain ${chainId}`;
                    if (!open) {
                        report("openProtocol", `${entryPath}/protocol`, notOpen);
                    } else if (isSubaccount && protocol === "three_f_base") {
                        report(
                            "mainAccount",
                            `${entryPath}/protocol`,
                            "must be declared for the strategy's own account",
                        );
                    }

                    const seenIds = new Set<string>();
                    for (const [idIndex, id] of ids.entries()) {
                        const normalized = id.toLowerCase();
                        if (seenIds.has(normalized)) {
                            report(
                                "uniqueMarketId",
                                `${entryPath}/ids/${idIndex}`,
                                "must not repeat a market identifier ignoring hex case",
                            );
                        }

                        seenIds.add(normalized);

                        if (open?.allowedIds && !open.allowedIds.includes(id)) {
                            report("openProtocol", `${entryPath}/ids/${idIndex}`, notOpen);
                        }
                    }
                }
            }
        }

        if (validationErrors.length === 0) {
            const accounts = chains.flatMap(accountsOn);
            const atHome = accounts.flatMap(({ chainId, path, isSubaccount, account }) =>
                isSubaccount && chainId === homeId ? [{ path, account: account! }] : [],
            );
            const [targetErrors, subaccountErrors] = await Promise.all([
                Promise.all(
                    accounts.map(({ chainId, protocols }) =>
                        validateMerkleTargets(protocols, chainId),
                    ),
                ),
                validateSubaccounts(
                    entityId,
                    atHome.map(({ account }) => account),
                ),
            ]);
            for (const [accountIndex, found] of targetErrors.entries()) {
                for (const { index, idIndex, message } of found) {
                    report(
                        "protocolIdentity",
                        `${accounts[accountIndex].path}/protocols/${index}${idIndex < 0 ? "" : `/ids/${idIndex}`}`,
                        message,
                    );
                }
            }

            for (const [index, message] of subaccountErrors.entries()) {
                if (message) {
                    report("strategyAccount", `${atHome[index].path}/account`, message);
                }
            }
        }
    }

    const errors = validationErrors.map((error) => normalizeErrors(error, lineMap));

    if (errors.length) {
        await github.addReview({
            body: messages.invalidInfoJson(),
            comments: errors.map(({ message, line }: { message: string; line: number }) => ({
                line,
                path: metadataPath,
                body: message,
            })),
        });

        throw new Error("The `info.json` file is invalid");
    }
}

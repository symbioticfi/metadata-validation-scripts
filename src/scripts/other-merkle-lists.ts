import * as fs from "fs/promises";
import * as path from "path";

import * as github from "./github";

/**
 * "8453:0x…" in lower case for each further account that the selected lists on main name.
 * Undefined when they can't be read, so that nothing passes because nobody looked.
 */
async function furtherAccounts(
    select: (list: string) => boolean,
): Promise<Set<string> | undefined> {
    const upstreamDir = github.getInput("upstream-checkout-path");
    if (!upstreamDir) {
        return undefined;
    }

    try {
        const listsDir = path.join(upstreamDir, "merkle-adapters");
        const names = (await fs.readdir(listsDir)).filter((name) => select(name.toLowerCase()));
        const accounts = await Promise.all(
            names.map(async (name) => {
                const { chains } = JSON.parse(
                    await fs.readFile(path.join(listsDir, name, "info.json"), "utf8"),
                ) as { chains: { chainId: number; account?: string }[] };

                return chains.flatMap(({ chainId, account }) =>
                    account ? [`${chainId}:${account.toLowerCase()}`] : [],
                );
            }),
        );

        return new Set(accounts.flat());
    } catch {
        return undefined;
    }
}

export const accountsInOwnList = (adapter: string) =>
    furtherAccounts((list) => list === adapter.toLowerCase());

export const accountsInOtherLists = (adapter: string) =>
    furtherAccounts((list) => list !== adapter.toLowerCase());

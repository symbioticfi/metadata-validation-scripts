import * as fs from "fs/promises";
import * as path from "path";

import * as github from "./github";

type NamedAccounts = {
    chainId: number;
    account?: string;
    subaccounts?: { account: string }[];
};

/** "8453:0x…" in lower case for each account that a list names, subaccounts included. */
export const accountsOf = (chains: NamedAccounts[]) =>
    chains.flatMap(({ chainId, account, subaccounts = [] }) =>
        [account, ...subaccounts.map((entry) => entry.account)].flatMap((named) =>
            named ? [`${chainId}:${named.toLowerCase()}`] : [],
        ),
    );

/**
 * All accounts that the selected lists on main name. Undefined when they can't be read, so that
 * nothing passes because nobody looked.
 */
async function namedAccounts(select: (list: string) => boolean): Promise<Set<string> | undefined> {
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
                ) as { chains: NamedAccounts[] };

                return accountsOf(chains);
            }),
        );

        return new Set(accounts.flat());
    } catch {
        return undefined;
    }
}

export const accountsInOwnList = (adapter: string) =>
    namedAccounts((list) => list === adapter.toLowerCase());

export const accountsInOtherLists = (adapter: string) =>
    namedAccounts((list) => list !== adapter.toLowerCase());

import * as fs from "fs/promises";
import * as path from "path";

import * as github from "./github";

/**
 * "8453:0x…" in lower case for each further account in a list other than this adapter's own.
 * Undefined when the lists can't be read, so that nothing passes because nobody looked.
 */
export async function accountsInOtherLists(adapter: string): Promise<Set<string> | undefined> {
    const upstreamDir = github.getInput("upstream-checkout-path");
    if (!upstreamDir) {
        return undefined;
    }

    try {
        const listsDir = path.join(upstreamDir, "merkle-adapters");
        const others = (await fs.readdir(listsDir)).filter(
            (name) => name.toLowerCase() !== adapter.toLowerCase(),
        );
        const accounts = await Promise.all(
            others.map(async (name) => {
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

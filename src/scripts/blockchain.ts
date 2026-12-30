import { createPublicClient, http } from "viem";
import * as allChains from "viem/chains";

import * as github from "./github";

/** The configured chain, or the one with this ID. */
export const getChain = (chainId = +github.getInput("chain-id", { required: true })) => {
    const chain = Object.values(allChains).find(({ id }) => id === chainId);

    if (!chain) {
        throw new Error(`Chain with id ${chainId} is not supported`);
    }

    return chain;
};

// shortcut: a further chain is read from viem's one public node, give it an input of its own when that refuses too often
export const createClient = (chainId?: number) => {
    const chain = getChain(chainId);
    const rpcUrl = chain.id === getChain().id ? github.getInput("rpc-url") : "";

    return createPublicClient({ chain, transport: http(rpcUrl || undefined) });
};

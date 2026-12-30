import { Address, isAddressEqual, parseAbi } from "viem";

import { createClient, getChain } from "./blockchain";

const abi = parseAbi([
    "function ACCOUNT_FACTORY() view returns (address)",
    "function account() view returns (address)",
    "function adapter() view returns (address)",
    "function owner() view returns (address)",
    "function isEntity(address) view returns (bool)",
]);

/** What is wrong with each account that the adapter's list calls a subaccount on the configured chain. */
export async function validateSubaccounts(
    entityId: string,
    accounts: string[],
): Promise<(string | undefined)[]> {
    if (accounts.length === 0) {
        return [];
    }

    const client = createClient();
    const read = (address: Address, functionName: "account" | "adapter" | "owner") =>
        client.readContract({ address, abi, functionName });

    const adapter = entityId.toLowerCase() as Address;
    const readStrategy = async () => {
        const [factory, account] = await Promise.all([
            client.readContract({ address: adapter, abi, functionName: "ACCOUNT_FACTORY" }),
            read(adapter, "account"),
        ]);

        return { factory, account, owner: await read(account, "owner") };
    };

    const strategy = readStrategy();

    return Promise.all(
        accounts.map(async (id) => {
            const account = id.toLowerCase() as Address;
            try {
                const main = await strategy;
                if (isAddressEqual(account, main.account)) {
                    return "is the strategy's own account";
                }

                const isMade = await client.readContract({
                    address: main.factory,
                    abi,
                    functionName: "isEntity",
                    args: [account],
                });
                if (!isMade) {
                    return "was not made by the strategy's account factory";
                }

                // Anybody can make an account that names this adapter. Its owner says whose it is.
                const [named, owner] = await Promise.all([
                    read(account, "adapter"),
                    read(account, "owner"),
                ]);
                if (!isAddressEqual(named, adapter)) {
                    return "belongs to another adapter";
                }

                return isAddressEqual(owner, main.owner)
                    ? undefined
                    : "has another owner than the strategy's account";
            } catch {
                return `could not be verified on ${getChain().name}`;
            }
        }),
    );
}

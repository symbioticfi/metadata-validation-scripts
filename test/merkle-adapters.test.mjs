import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { encodePng, Image } from "image-js";
import { getAddress, toFunctionSelector } from "viem";

const actionPath = fileURLToPath(new URL("../dist/index.cjs", import.meta.url));
const extractorPath = fileURLToPath(
    new URL("../.github/workflows/scripts/extract-metadata.ts", import.meta.url),
);
const adapter = "0x1111111111111111111111111111111111111111";
const registry = "0x2222222222222222222222222222222222222222";
const vault = "0x3333333333333333333333333333333333333333";
const marketId = `0x${"ab".repeat(32)}`;
const lidoMarketId = "0xe4af8961b4e5a779b85d8c461be1007e4b78a7933976e0a5f23121682020de29";
const metadataPath = `merkle-adapters/${adapter}/info.json`;
const emptyInfo = { chains: [{ chainId: 1, protocols: [] }] };
const allowlist = JSON.parse(
    await readFile(new URL("../src/scripts/config/merkle-protocols.json", import.meta.url), "utf8"),
);
const tokenAllowlist = JSON.parse(
    await readFile(new URL("../src/scripts/config/merkle-tokens.json", import.meta.url), "utf8"),
);
const tokenIds = Object.values(tokenAllowlist["1"]);
const usdc = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";
const zero = `0x${"0".repeat(40)}`;
const account = `0x${"ab".repeat(20)}`;
const home = { chainId: 1, protocols: [] };
const base = (change) => ({ chainId: 8453, account, protocols: [], ...change });
// The strategy's own account at home, its owner, and what made both accounts.
const mainAccount = `0x${"4d".repeat(20)}`;
const owner = `0x${"c0".repeat(20)}`;
const accountFactory = `0x${"fa".repeat(20)}`;
const subaccount = `0x${"cd".repeat(20)}`;
const sub = (change) => ({ account: subaccount, protocols: [], ...change });
const strategyGetters = ["ACCOUNT_FACTORY()", "account()", "adapter()", "owner()"];
const baseUsdc = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const baseCbbtc = "0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf";
const lagoonVaults = [
    "0xdae854d0896ad2fee335689a3f7b4a95fd1a3e46",
    "0xce0b790ae0d8cf91e01f3fb69025e14569b574f3",
    "0x03d1ec0d01b659b89a87eabb56e4af5cb6e14bfc",
    "0x28663161f9fa2963eb6102b88a741e195e974df6",
    "0x6a39fe461278376f61acbbb6759550e24a78a7b2",
    "0xd2386d8413c2ec4a761901da14c74a98ebe5054b",
    "0xcda323c2df692d989b24ba51d0acca924cf9a344",
    "0x78295b34d940c780c8c02a607fedf58242e7df2c",
    "0x4ef75e307f7edbf0462c679192c1ff7e911c389a",
];
const targetProtocols = [
    "aave_v3",
    "aave_v4",
    "ember",
    "euler",
    "lagoon",
    "lido_lend",
    "morpho_blue",
    "morpho_vaultv2",
    "tokens",
];
// merkle-nav deployments/mainnet.jsonc, rwa.products (Ethereum block 26637381).
const infinifiTokens = {
    iusd: "0x48f9e38f3070ad8945dfeae3fa70987722e3d89c",
    liusd1w: "0x12b004719fb632f1e7c010c6f5d6009fb4258442",
    liusd2w: "0xf1839becaf586814d022f16cdb3504ff8d8ff361",
    liusd4w: "0x66bcf6151d5558afb47c38b20663589843156078",
    liusd6w: "0xb06cc4548febff3d66a680f9c516381c79bc9707",
    liusd8w: "0xf68b95b7e851170c0e5123a3249dd1ca46215085",
    liusd13w: "0xbd3f9814eb946e617f1d774a6762cdbec0bf087a",
};
const namedProducts = {
    midas: [
        "carrytradeusdtryleverage",
        "stockmarkettrbasistrade",
        "mapollo",
        "mbasis",
        "medge",
        "mfone",
        "mglo",
        "mglobal",
        "mhyper",
        "mhyperbtc",
        "mm1usd",
        "mrox",
        "mre7btc",
        "mre7yield",
        "msl",
        "mtbill",
    ],
    centrifuge: ["acrdx", "hyb", "jaaa", "jtrsy", "dejaaa", "dejtrsy"],
    pareto: ["aa_falconxusdc", "aa_fasanara", "aa_adaptivefrontier", "aa_rockawayx"],
    hastra: ["prime", "auto", "wylds"],
    infinifi: Object.keys(infinifiTokens),
    openeden: ["hybond", "tbill"],
    noon: ["susn", "usn"],
    securitize: ["hinc"],
    mellow: ["pro_eth", "earn_eth", "earn_usd"],
};

const execute = (args, options) =>
    new Promise((resolve) => {
        execFile(process.execPath, args, options, (error, stdout, stderr) => {
            resolve({ code: error?.code ?? 0, output: stdout + stderr });
        });
    });

async function fixture(t) {
    const cwd = await mkdtemp(path.join(tmpdir(), "merkle-metadata-"));
    t.after(() => rm(cwd, { recursive: true, force: true }));

    const calls = [];
    const baseCalls = [];
    const eulerUrls = [];
    const githubCalls = [];
    const state = {
        eulerMetadata: undefined,
        defaultEulerMetadata: {},
        eulerStatus: 200,
        baseStatus: 200,
        registered: true,
        factory: registry,
        factoryResult: undefined,
        invalidTargets: new Set(),
        marketCores: {},
        // Tokens that vault asset() and market idToMarketParams() report; the zero
        // address touches no token.
        assets: {},
        marketTokens: [zero, zero],
        // What the adapter and the accounts at home say about themselves. "0x" answers nothing.
        strategy: {
            [adapter]: { "ACCOUNT_FACTORY()": accountFactory, "account()": mainAccount },
            [mainAccount]: { "adapter()": adapter, "owner()": owner },
            [subaccount]: { "adapter()": adapter, "owner()": owner },
        },
    };
    const server = createServer(async (request, response) => {
        if (request.url.startsWith("/euler-metadata")) {
            eulerUrls.push(request.url);
            response.writeHead(state.eulerStatus, { "content-type": "application/json" });
            response.end(JSON.stringify(state.eulerMetadata ?? state.defaultEulerMetadata));
            return;
        }
        let body = "";
        for await (const chunk of request) {
            body += chunk;
        }
        const call = JSON.parse(body);
        if (request.url.startsWith("/repos/")) {
            githubCalls.push({ method: request.method, url: request.url, body: call });
            response.writeHead(201, { "content-type": "application/json" });
            response.end(JSON.stringify({ id: 1 }));
            return;
        }
        const onBase = request.url.startsWith("/base");
        (onBase ? baseCalls : calls).push(call);
        if (onBase && state.baseStatus !== 200) {
            response.writeHead(state.baseStatus);
            response.end();
            return;
        }
        response.setHeader("content-type", "application/json");
        if (call.params?.[0]?.to === adapter && call.params[0].data === "0x2dd31000") {
            response.end(
                JSON.stringify({
                    jsonrpc: "2.0",
                    id: call.id,
                    result: state.factoryResult ?? `0x${state.factory.slice(2).padStart(64, "0")}`,
                }),
            );
            return;
        }
        if (
            (call.params?.[0]?.to === registry || call.params?.[0]?.to === state.factory) &&
            call.params[0].data !== `0x14887c58${adapter.slice(2).padStart(64, "0")}`
        ) {
            response.end(
                JSON.stringify({
                    jsonrpc: "2.0",
                    id: call.id,
                    error: { code: -32000, message: "Unsupported factory or registry call" },
                }),
            );
            return;
        }
        const word = (address) => address.slice(2).padStart(64, "0");
        const getter = strategyGetters.find(
            (name) => toFunctionSelector(name) === call.params?.[0]?.data,
        );
        if (getter) {
            const said = state.strategy[call.params[0].to.toLowerCase()]?.[getter];
            const result = said ? `0x${word(said)}` : "0x";
            response.end(JSON.stringify({ jsonrpc: "2.0", id: call.id, result }));
            return;
        }
        if (call.params?.[0]?.data === "0x38d52e0f") {
            const token = state.assets[call.params[0].to.toLowerCase()] ?? zero;
            response.end(
                JSON.stringify({ jsonrpc: "2.0", id: call.id, result: `0x${word(token)}` }),
            );
            return;
        }
        if (call.params?.[0]?.data?.startsWith("0x2c3c9157")) {
            const result = `0x${[...state.marketTokens, zero, zero, zero].map(word).join("")}`;
            response.end(JSON.stringify({ jsonrpc: "2.0", id: call.id, result }));
            return;
        }
        const target = call.params?.[0]?.data?.slice(-64)?.replace(/^0+/, "")?.toLowerCase();
        const market = call.params?.[0]?.data?.startsWith("0x5c60e39a");
        const id = `0x${target?.padStart(market ? 64 : 40, "0")}`;
        const core = state.marketCores[id];
        const valid =
            !state.invalidTargets.has(id) && (!core || call.params[0].to.toLowerCase() === core);
        const result = market
            ? `0x${[0, 0, 0, 0, valid ? 1 : 0, 0].map((word) => word.toString(16).padStart(64, "0")).join("")}`
            : `0x${(call.params?.[0]?.to === registry || call.params?.[0]?.to === state.factory ? Number(state.registered) : Number(valid)).toString(16).padStart(64, "0")}`;
        response.end(JSON.stringify({ jsonrpc: "2.0", id: call.id, result }));
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    t.after(() => new Promise((resolve) => server.close(resolve)));

    // Euler's directory and the public node of Base are the two addresses the action knows itself.
    const bootstrapPath = path.join(cwd, "mock-fetch.mjs");
    await writeFile(
        bootstrapPath,
        `
const original = globalThis.fetch;
const local = "http://127.0.0.1:${server.address().port}";
globalThis.fetch = (input, init) => original(
    typeof input === "string"
        ? input
            .replace("https://app.euler.finance/api/public/metadata", local + "/euler-metadata")
            .replace("https://mainnet.base.org", local + "/base")
        : input, init);
`,
    );
    await mkdir(path.join(cwd, "upstream/merkle-adapters"), { recursive: true });

    const env = {
        ...process.env,
        GITHUB_REPOSITORY: "symbioticfi/metadata-mainnet",
        GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`,
        LOCAL_ACTION_RUN: "true",
        INPUT_ISSUE: "1",
        INPUT_TOKEN: "local-test",
        "INPUT_CHAIN-ID": "1",
        "INPUT_RPC-URL": `http://127.0.0.1:${server.address().port}`,
        "INPUT_VAULT-REGISTRY": registry,
        "INPUT_OPERATOR-REGISTRY": registry,
        "INPUT_NETWORK-REGISTRY": registry,
        "INPUT_ADAPTER-REGISTRY": registry,
        "INPUT_UPSTREAM-CHECKOUT-PATH": "upstream",
    };

    return {
        cwd,
        calls,
        baseCalls,
        eulerUrls,
        githubCalls,
        state,
        write: async (file, content) => {
            const fullPath = path.join(cwd, file);
            await mkdir(path.dirname(fullPath), { recursive: true });
            await writeFile(fullPath, content);
        },
        run: async (files = [metadataPath], inputs = {}) => {
            // Unless a test supplies lifecycle evidence, selected synthetic EVaults are active.
            state.defaultEulerMetadata = {};
            for (const file of files) {
                try {
                    const info = JSON.parse(await readFile(path.join(cwd, file), "utf8"));
                    for (const chain of info.chains ?? []) {
                        for (const entry of chain.protocols ?? []) {
                            if (entry.protocol !== "euler") continue;
                            for (const address of entry.ids ?? []) {
                                state.defaultEulerMetadata[address] = { address, type: "evk" };
                            }
                        }
                    }
                } catch {
                    /* Invalid documents are handled by the action itself. */
                }
            }
            return execute(["--import", bootstrapPath, actionPath], {
                cwd,
                env: { ...env, INPUT_FILES: files.join(" "), ...inputs },
            });
        },
        extract: () => execute([extractorPath], { cwd, env }),
    };
}

test("bundled action accepts name-only RWAs, vaults, pools, and bytes32 markets", async (t) => {
    const f = await fixture(t);
    await f.write(
        metadataPath,
        JSON.stringify({
            chains: [
                {
                    chainId: 1,
                    protocols: [
                        { protocol: "aa_falconxusdc", ids: [] },
                        { protocol: "mglobal", ids: [] },
                        { protocol: "morpho_vaultv2", ids: [vault, adapter] },
                        { protocol: "morpho_blue", ids: [marketId] },
                        { protocol: "aave_v3", ids: ["core"] },
                        { protocol: "euler", ids: [vault], subaccounts: [0, 1] },
                        { protocol: "tokens", ids: [usdc] },
                    ],
                },
            ],
        }),
    );
    const result = await f.run();
    assert.equal(result.code, 0, result.output);
    // Adapter factory and membership, four target identities, then one token read each.
    assert.equal(f.calls.length, 10);
    assert.ok(f.calls.every((call) => call.method === "eth_call"));
    assert.ok(
        f.calls.some(
            (call) =>
                call.params[0].to === registry && call.params[0].data.endsWith(adapter.slice(2)),
        ),
    );
});

test("empty metadata declares no integrations", async (t) => {
    const f = await fixture(t);
    await f.write(metadataPath, JSON.stringify(emptyInfo));
    const result = await f.run();
    assert.equal(result.code, 0, result.output);
});

test("on-chain protocol identity rejects unrelated targets", async (t) => {
    for (const [protocol, id, extra] of [
        ["euler", vault, { subaccounts: [0] }],
        ["morpho_vaultv2", vault, {}],
        ["morpho_blue", marketId, {}],
        ["lido_lend", lidoMarketId, {}],
    ]) {
        await t.test(protocol, async (context) => {
            const f = await fixture(context);
            f.state.invalidTargets.add(id.toLowerCase());
            await f.write(
                metadataPath,
                JSON.stringify({
                    chains: [{ chainId: 1, protocols: [{ protocol, ids: [id], ...extra }] }],
                }),
            );
            const result = await f.run();
            assert.equal(result.code, 1, result.output);
            assert.match(result.output, new RegExp(`not a registered ${protocol} target`));
        });
    }
});

test("direct markets use the declared protocol's core for registration and token reads", async (t) => {
    const lido = "0x026a770badc7126c7252ef8d407e5b9c56147491";
    const blue = "0xbbbbbbbbbb9cc5e90e3b3af64bdaf62c37eeffcb";
    for (const [protocol, core, id, valid] of [
        ["lido_lend", lido, lidoMarketId, true],
        ["morpho_blue", blue, marketId, true],
        ["lido_lend", lido, marketId, false],
        ["morpho_blue", blue, lidoMarketId, false],
    ]) {
        await t.test(`${protocol}: ${valid ? "own market" : "wrong core"}`, async (context) => {
            const f = await fixture(context);
            f.state.marketCores = { [lidoMarketId]: lido, [marketId]: blue };
            const { weth, wsteth } = tokenAllowlist["1"];
            f.state.marketTokens = [weth, wsteth];
            const protocols = [
                { protocol, ids: [id] },
                { protocol: "tokens", ids: [weth, wsteth] },
            ];
            await f.write(metadataPath, JSON.stringify({ chains: [{ chainId: 1, protocols }] }));
            const result = await f.run();
            assert.equal(result.code, valid ? 0 : 1, result.output);
            if (!valid)
                assert.match(result.output, new RegExp(`not a registered ${protocol} target`));
            const reads = f.calls
                .map(({ params }) => params[0])
                .filter(({ data }) => data.endsWith(id.slice(2)));
            assert.deepEqual(
                reads.map(({ to, data }) => [to.toLowerCase(), data.slice(0, 10)]),
                valid
                    ? [
                          [core, "0x5c60e39a"],
                          [core, "0x2c3c9157"],
                      ]
                    : [[core, "0x5c60e39a"]],
            );
        });
    }
});

test("Lido Lend rejects non-Ethereum scopes even when inactive", async (t) => {
    const f = await fixture(t);
    const chains = [
        { chainId: 1, protocols: [] },
        { chainId: 11155111, protocols: [{ protocol: "lido_lend", ids: [lidoMarketId] }] },
    ];
    await f.write(metadataPath, JSON.stringify({ chains }));
    for (const chainId of ["1", "11155111"]) {
        const result = await f.run([metadataPath], { "INPUT_CHAIN-ID": chainId });
        assert.equal(result.code, 1, result.output);
        assert.match(result.output, /Add review/);
    }
    assert.equal(f.calls.length, 4);
});

test("target address casing preserves canonical membership checks", async (t) => {
    const cases = [
        ["lowercase", usdc, true],
        ["checksum", getAddress(usdc), true],
        ["uppercase", `0x${usdc.slice(2).toUpperCase()}`, true],
        ["mixed", `0xA${usdc.slice(3)}`, true],
        ["unregistered uppercase", `0x${usdc.slice(2).toUpperCase()}`, false],
    ];

    for (const protocol of ["euler", "morpho_vaultv2"]) {
        for (const [name, id, registered] of cases) {
            await t.test(`${protocol}: ${name}`, async (context) => {
                const f = await fixture(context);
                if (!registered) {
                    f.state.invalidTargets.add(usdc);
                }
                await f.write(
                    metadataPath,
                    JSON.stringify({
                        chains: [
                            {
                                chainId: 1,
                                protocols: [
                                    {
                                        protocol,
                                        ids: [id],
                                        ...(protocol === "euler" ? { subaccounts: [0] } : {}),
                                    },
                                ],
                            },
                        ],
                    }),
                );
                const result = await f.run();
                assert.equal(result.code, registered ? 0 : 1, result.output);
                if (!registered) {
                    assert.match(result.output, new RegExp(`not a registered ${protocol} target`));
                }
                assert.equal(f.calls.length, registered ? 4 : 3);
                assert.ok(
                    f.calls
                        .find(
                            (call) =>
                                call.params[0].to !== registry && call.params[0].to !== adapter,
                        )
                        .params[0].data.endsWith(usdc.slice(2)),
                );
            });
        }
    }
});

test("bundled allowlist accepts every collected protocol and product", async (t) => {
    assert.deepEqual(
        Object.keys(allowlist).sort(),
        [
            ...targetProtocols,
            "three_f",
            "three_f_base",
            "merkl",
            "iris",
            ...Object.values(namedProducts).flat(),
        ].sort(),
    );
    assert.deepEqual(
        Object.keys(allowlist)
            .filter((protocol) => allowlist[protocol].requiresIds)
            .sort(),
        [...targetProtocols].sort(),
    );
    for (const [protocol, rule] of Object.entries(allowlist)) {
        assert.match(protocol, /^[a-z0-9]+(?:_[a-z0-9]+)*$/);
        assert.equal(typeof rule.requiresIds, "boolean");
        assert.ok(["none", "address", "bytes32", "name"].includes(rule.idType));
        assert.equal(rule.requiresIds, rule.idType !== "none");
    }

    const f = await fixture(t);
    await f.write(
        metadataPath,
        JSON.stringify({
            chains: [
                {
                    chainId: 1,
                    protocols: Object.entries(allowlist).map(([protocol, rule]) => ({
                        protocol,
                        ids:
                            protocol === "tokens"
                                ? tokenIds
                                : rule.requiresIds
                                  ? [
                                        rule.allowedIds?.[0] ??
                                            (rule.idType === "bytes32" ? marketId : vault),
                                    ]
                                  : [],
                        ...(protocol === "euler" ? { subaccounts: [0] } : {}),
                    })),
                },
            ],
        }),
    );
    const result = await f.run();
    assert.equal(result.code, 0, result.output);
});

test("tokens on Base are ten that the NAV prices on Ethereum", () => {
    assert.deepEqual(Object.keys(tokenAllowlist), ["1", "8453"]);
    const names = Object.keys(tokenAllowlist["8453"]);
    assert.deepEqual(names.toSorted(), [
        "aave",
        "cbbtc",
        "eurc",
        "gho",
        "lbtc",
        "tbtc",
        "usdc",
        "weeth",
        "weth",
        "wsteth",
    ]);
    assert.ok(names.every((name) => Object.hasOwn(tokenAllowlist["1"], name)));
    assert.equal(tokenAllowlist["8453"].usdc, baseUsdc);
    assert.equal(tokenAllowlist["8453"].cbbtc, baseCbbtc);
});

test("tokens accepts exactly the twenty-six NAV wallet token addresses", async (t) => {
    assert.deepEqual(Object.keys(tokenAllowlist["1"]).sort(), [
        "aave",
        "ausd",
        "cbbtc",
        "dai",
        "eurc",
        "frxusd",
        "gho",
        "lbtc",
        "link",
        "paxg",
        "pyusd",
        "rlusd",
        "solvbtc",
        "tbtc",
        "teth",
        "unibtc",
        "usd1",
        "usdc",
        "usde",
        "usdg",
        "usds",
        "usdt",
        "wbtc",
        "weeth",
        "weth",
        "wsteth",
    ]);
    assert.equal(new Set(tokenIds).size, 26);
    const f = await fixture(t);
    await f.write(
        metadataPath,
        JSON.stringify({
            chains: [{ chainId: 1, protocols: [{ protocol: "tokens", ids: tokenIds }] }],
        }),
    );
    const result = await f.run();
    assert.equal(result.code, 0, result.output);
});

test("tETH is a wallet token that also requires its wstETH quote asset", async (t) => {
    const teth = "0xD11c452fc99cF405034ee446803b6F6c1F6d5ED8";
    for (const [name, ids, code] of [
        ["alone", [teth], 1],
        ["with wstETH", [teth, tokenAllowlist["1"].wsteth], 0],
    ]) {
        await t.test(name, async (context) => {
            const f = await fixture(context);
            await f.write(
                metadataPath,
                JSON.stringify({
                    chains: [{ chainId: 1, protocols: [{ protocol: "tokens", ids }] }],
                }),
            );
            const result = await f.run();
            assert.equal(result.code, code, result.output);
            if (code) assert.match(result.output, new RegExp(tokenAllowlist["1"].wsteth));
        });
    }
});

test("token address matching accepts checksum and uppercase hex spelling", async (t) => {
    const f = await fixture(t);
    await f.write(
        metadataPath,
        JSON.stringify({
            chains: [
                {
                    chainId: 1,
                    protocols: [
                        {
                            protocol: "tokens",
                            ids: [
                                "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
                                "0x" + tokenAllowlist["1"].weth.slice(2).toUpperCase(),
                                "0xD11c452fc99cF405034ee446803b6F6c1F6d5ED8",
                                "0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0",
                                "0x7A56E1C57C7475CCf742a1832B028F0456652F97",
                                "0x45804880De22913dAFE09f4980848ECE6EcbAf78",
                                "0x004E9C3EF86bc1ca1f0bB5C7662861Ee93350568",
                                "0xdC035D45d973E3EC169d2276DDab16f1e407384F",
                            ],
                        },
                    ],
                },
            ],
        }),
    );
    const result = await f.run();
    assert.equal(result.code, 0, result.output);
});

test("token addresses cannot be reused on a chain without a token allowlist", async (t) => {
    const f = await fixture(t);
    await f.write(
        metadataPath,
        JSON.stringify({
            chains: [{ chainId: 11155111, protocols: [{ protocol: "tokens", ids: tokenIds }] }],
        }),
    );
    const result = await f.run([metadataPath], { "INPUT_CHAIN-ID": "11155111" });
    assert.equal(result.code, 1, result.output);
    assert.match(result.output, /Add review/);
    assert.match(result.output, /info.json.*invalid/);
});

test("token allowlists follow each scope chain rather than the action chain", async (t) => {
    const f = await fixture(t);
    const ids = Object.values(tokenAllowlist["8453"] ?? {});
    for (const [onBase, code] of [
        [ids, 0],
        [[...ids, usdc], 1],
    ]) {
        await f.write(
            metadataPath,
            JSON.stringify({
                chains: [
                    { chainId: 1, protocols: [{ protocol: "tokens", ids: tokenIds }] },
                    base({ protocols: [{ protocol: "tokens", ids: onBase }] }),
                ],
            }),
        );
        const result = await f.run();
        assert.equal(result.code, code, result.output);
        if (code) assert.match(result.output, /Must match pattern/);
    }
    assert.equal(f.baseCalls.length, 0);
});

test("only configured-chain targets reach the action RPC", async (t) => {
    const f = await fixture(t);
    const euler = (id) => ({ protocol: "euler", ids: [id], subaccounts: [0] });
    await f.write(
        metadataPath,
        JSON.stringify({
            chains: [
                base({ protocols: [euler(marketId.slice(0, 42))] }),
                { chainId: 1, protocols: [euler(vault)] },
            ],
        }),
    );
    const result = await f.run();
    assert.equal(result.code, 0, result.output);
    const asked = (calls) => calls.map(({ params }) => [params[0].to, params[0].data.slice(-40)]);
    // Factory and membership of the adapter, then membership and asset() of the vault.
    assert.equal(f.calls.length, 4);
    assert.ok(asked(f.calls).some(([, last]) => last === vault.slice(2)));
    assert.ok(asked(f.calls).every((call) => !call.join().includes(account.slice(2))));
    assert.equal(f.baseCalls.length, 2);
    assert.ok(asked(f.baseCalls).every((call) => !call.join().includes(vault.slice(2))));
});

const refusedChains = [
    [
        "no account",
        [home, { chainId: 8453, protocols: [] }],
        /Must name the strategy's account on chain 8453/,
    ],
    ["the zero address", [home, base({ account: zero })], /Must match pattern/],
    [
        "an account at home",
        [{ ...home, account }],
        /Must not name an account on the configured chain 1/,
    ],
    ["another chain", [home, base({ chainId: 10 })], /Chain 10 is not supported/],
    [
        "another chain without an account",
        [home, { chainId: 10, protocols: [] }],
        /Chain 10 is not supported/,
    ],
    [
        "a product that isn't open there",
        [home, base({ protocols: [{ protocol: "lagoon", ids: [lagoonVaults[0]] }] })],
        /Is not supported on chain 8453/,
    ],
    [
        "a market that isn't there",
        [home, base({ protocols: [{ protocol: "aave_v3", ids: ["lido"] }] })],
        /Is not supported on chain 8453/,
    ],
    [
        "Ethereum's USDC",
        [home, base({ protocols: [{ protocol: "tokens", ids: [usdc] }] })],
        /Must match pattern/,
    ],
];
const refusedSubaccounts = [
    ["none in the list", [{ ...home, subaccounts: [] }], /Must NOT have fewer than 1 items/],
    [
        "a second layer",
        [{ ...home, subaccounts: [sub({ subaccounts: [sub({ account: vault })] })] }],
        /Must NOT have additional properties/,
    ],
    [
        "a chain of its own",
        [{ ...home, subaccounts: [sub({ chainId: 1 })] }],
        /Must NOT have additional properties/,
    ],
    [
        "no address",
        [{ ...home, subaccounts: [{ protocols: [] }] }],
        /Must have required property 'account'/,
    ],
    [
        "no protocols",
        [{ ...home, subaccounts: [{ account: subaccount }] }],
        /Must have required property 'protocols'/,
    ],
    [
        "the zero address",
        [{ ...home, subaccounts: [sub({ account: zero })] }],
        /Must match pattern/,
    ],
    [
        "the same one twice",
        [{ ...home, subaccounts: [sub(), sub({ account: `0x${"CD".repeat(20)}` })] }],
        /Must not repeat an account on chain 1/,
    ],
    [
        "the strategy's own account on Base",
        [home, base({ subaccounts: [sub({ account: `0x${"AB".repeat(20)}` })] })],
        /Must not repeat an account on chain 8453/,
    ],
    [
        "3F on Base",
        [{ ...home, subaccounts: [sub({ protocols: [{ protocol: "three_f_base", ids: [] }] })] }],
        /Must be declared for the strategy's own account/,
    ],
    [
        "a protocol twice",
        [
            {
                ...home,
                subaccounts: [
                    sub({
                        protocols: [
                            { protocol: "aave_v3", ids: ["core"] },
                            { protocol: "aave_v3", ids: ["lido"] },
                        ],
                    }),
                ],
            },
        ],
        /Must not repeat a portfolio protocol/,
    ],
    [
        "a product that isn't open on Base",
        [
            home,
            base({
                subaccounts: [sub({ protocols: [{ protocol: "lagoon", ids: [lagoonVaults[0]] }] })],
            }),
        ],
        /Is not supported on chain 8453/,
    ],
    [
        "a product of Ethereum on Base",
        [home, base({ subaccounts: [sub({ protocols: [{ protocol: "mglobal", ids: [] }] })] })],
        /Is not supported on chain 8453/,
    ],
    [
        "Ethereum's USDC on Base",
        [home, base({ subaccounts: [sub({ protocols: [{ protocol: "tokens", ids: [usdc] }] })] })],
        /Must match pattern/,
    ],
];

for (const [kind, name, chains, message] of [
    ...refusedChains.map((row) => ["further chain", ...row]),
    ...refusedSubaccounts.map((row) => ["subaccount", ...row]),
]) {
    test(`a ${kind} is refused before anything is looked up: ${name}`, async (t) => {
        const f = await fixture(t);
        await f.write(metadataPath, JSON.stringify({ chains }));
        const result = await f.run();
        assert.equal(result.code, 1, result.output);
        assert.match(result.output, message);
        assert.equal(f.calls.length, 2);
        assert.equal(f.baseCalls.length, 0);
    });
}

test("nothing more is said about a chain that is not supported", async (t) => {
    const f = await fixture(t);
    await f.write(
        metadataPath,
        JSON.stringify({
            chains: [home, { chainId: 10, protocols: [{ protocol: "aave_v3", ids: ["core"] }] }],
        }),
    );
    const result = await f.run([metadataPath], { LOCAL_ACTION_RUN: "false" });
    assert.equal(result.code, 1, result.output);
    assert.deepEqual(
        f.githubCalls[0].body.comments.map(({ body }) => body),
        ["Chain 10 is not supported"],
    );
});

test("a list for Base passes, and its products are looked up on Base only", async (t) => {
    const { cases } = JSON.parse(
        await readFile(new URL("./fixtures/merkle-schema-parity.json", import.meta.url), "utf8"),
    );
    const f = await fixture(t);
    f.state.assets = {
        "0xeaa709fdb7cccfbbf5185febf183f0138cde5983": baseUsdc,
        "0xbeef0e0834849acc03f0089f01f4f1eeb06873c9": baseUsdc,
    };
    f.state.marketTokens = [baseUsdc, baseCbbtc];
    await f.write(metadataPath, cases.find(({ name }) => name === "two_chains").raw);
    const result = await f.run();
    assert.equal(result.code, 0, result.output);
    assert.deepEqual(
        new Set(f.baseCalls.map(({ params }) => params[0].to.toLowerCase())),
        new Set([
            "0x7f321498a801a191a93c840750ed637149ddf8d0", // Euler's factory there
            "0x4501125508079a99ebbebce205dec9593c2b5857", // Morpho's vault factory there
            "0xbbbbbbbbbb9cc5e90e3b3af64bdaf62c37eeffcb",
            "0xeaa709fdb7cccfbbf5185febf183f0138cde5983", // asset()
            "0xbeef0e0834849acc03f0089f01f4f1eeb06873c9", // asset()
        ]),
    );
    assert.equal(f.calls.length, 2);
    assert.equal(f.eulerUrls.length, 1);
    assert.match(f.eulerUrls[0], /chainId=8453$/);
});

test("a token listed at home is not listed on Base", async (t) => {
    const f = await fixture(t);
    f.state.assets[vault] = baseCbbtc;
    const chains = (ids) => [
        { chainId: 1, protocols: [{ protocol: "tokens", ids: [tokenAllowlist["1"].cbbtc] }] },
        base({
            protocols: [
                { protocol: "morpho_vaultv2", ids: [vault] },
                { protocol: "tokens", ids },
            ],
        }),
    ];
    await f.write(metadataPath, JSON.stringify({ chains: chains([baseUsdc]) }));
    const without = await f.run();
    assert.equal(without.code, 1, without.output);
    assert.match(without.output, new RegExp(`touches ${baseCbbtc}, which metadata must list`, "i"));
    await f.write(metadataPath, JSON.stringify({ chains: chains([baseUsdc, baseCbbtc]) }));
    const listed = await f.run();
    assert.equal(listed.code, 0, listed.output);
});

test("a subaccount passes when the chain says it is the strategy's", async (t) => {
    const f = await fixture(t);
    await f.write(
        metadataPath,
        JSON.stringify({
            // The same address on two chains is two accounts.
            chains: [{ ...home, subaccounts: [sub()] }, base({ subaccounts: [sub()] })],
        }),
    );
    const result = await f.run();
    assert.equal(result.code, 0, result.output);
    // The adapter's factory and membership, then who made the subaccount, whose it is and who owns both.
    assert.equal(f.calls.length, 2 + 6);
    assert.equal(f.baseCalls.length, 0);
});

test("a subaccount that isn't the strategy's is refused on its line", async (t) => {
    const stranger = `0x${"57".repeat(20)}`;
    for (const [name, account, change, message] of [
        [
            "made by somebody else's factory",
            subaccount,
            (state) => state.invalidTargets.add(subaccount),
            "Was not made by the strategy's account factory",
        ],
        [
            "of another adapter",
            subaccount,
            ({ strategy }) => (strategy[subaccount]["adapter()"] = vault),
            "Belongs to another adapter",
        ],
        ["the strategy's own account", mainAccount, () => {}, "Is the strategy's own account"],
        [
            "a stranger's that names this adapter",
            subaccount,
            ({ strategy }) => (strategy[subaccount]["owner()"] = stranger),
            "Has another owner than the strategy's account",
        ],
        [
            "one that says nothing about itself",
            subaccount,
            ({ strategy }) => delete strategy[subaccount],
            "Could not be verified on Ethereum",
        ],
        [
            "an adapter that says nothing",
            subaccount,
            ({ strategy }) => delete strategy[adapter]["account()"],
            "Could not be verified on Ethereum",
        ],
    ]) {
        await t.test(name, async (context) => {
            const f = await fixture(context);
            change(f.state);
            await f.write(
                metadataPath,
                `{\n  "chains": [{\n    "chainId": 1, "protocols": [],\n    "subaccounts": [\n      { "account": "${account}", "protocols": [] }\n    ]\n  }]\n}\n`,
            );
            const result = await f.run([metadataPath], { LOCAL_ACTION_RUN: "false" });
            assert.equal(result.code, 1, result.output);
            assert.deepEqual(
                f.githubCalls[0].body.comments.map(({ line, body }) => [line, body]),
                [[5, message]],
            );
        });
    }
});

test("a subaccount's products and tokens are its own", async (t) => {
    const f = await fixture(t);
    f.state.assets[vault] = usdc;
    const morpho = { protocol: "morpho_vaultv2", ids: [vault] };
    const tokens = { protocol: "tokens", ids: [usdc] };
    const chains = (...protocols) => [
        { chainId: 1, protocols: [tokens], subaccounts: [sub({ protocols })] },
    ];
    await f.write(metadataPath, JSON.stringify({ chains: chains(morpho) }, null, 1));
    const without = await f.run([metadataPath], { LOCAL_ACTION_RUN: "false" });
    assert.equal(without.code, 1, without.output);
    const [comment] = f.githubCalls[0].body.comments;
    assert.match(comment.body, new RegExp(`Touches ${usdc}, which metadata must list in tokens`));
    const lines = JSON.stringify({ chains: chains(morpho) }, null, 1).split("\n");
    assert.match(lines[comment.line - 1], new RegExp(vault));

    await f.write(metadataPath, JSON.stringify({ chains: chains(morpho, tokens) }));
    const listed = await f.run();
    assert.equal(listed.code, 0, listed.output);
});

test("a subaccount belongs to one list and stays there", async (t) => {
    const other = `upstream/merkle-adapters/${vault}/info.json`;
    const own = `upstream/${metadataPath}`;
    const upper = `0x${"CD".repeat(20)}`;
    const atHome = [{ ...home, subaccounts: [sub()] }];
    const onBase = [home, base({ subaccounts: [sub()] })];
    const taken = (chainId) => new RegExp(`Is already named by another list for chain ${chainId}`);
    const kept = (chainId) => new RegExp(`Must keep account ${subaccount} on chain ${chainId}`);
    for (const [name, file, there, now, message] of [
        [
            "another list has it",
            other,
            [{ ...home, subaccounts: [sub({ account: upper })] }],
            atHome,
            taken(1),
        ],
        [
            "it is another strategy's account on Base",
            other,
            [home, base({ account: upper })],
            onBase,
            taken(8453),
        ],
        [
            "another strategy's subaccount becomes the account on Base",
            other,
            [home, base({ account: vault, subaccounts: [sub({ account: upper })] })],
            [home, base({ account: subaccount })],
            taken(8453),
        ],
        [
            "another list has it on another chain",
            other,
            [home, base({ account: upper })],
            atHome,
            null,
        ],
        [
            "its own list has it",
            own,
            [{ ...home, subaccounts: [sub({ account: upper })] }],
            atHome,
            null,
        ],
        ["it is dropped at home", own, atHome, [home], kept(1)],
        ["it is dropped on Base", own, onBase, [home, base()], kept(8453)],
        [
            "another takes its place",
            own,
            [home, base({ subaccounts: [sub()] })],
            [home, base({ subaccounts: [sub({ account: vault })] })],
            kept(8453),
        ],
        [
            "one more comes",
            own,
            onBase,
            [home, base({ subaccounts: [sub(), sub({ account: vault })] })],
            null,
        ],
    ]) {
        await t.test(name, async (context) => {
            const f = await fixture(context);
            await f.write(metadataPath, JSON.stringify({ chains: now }));
            await f.write(file, JSON.stringify({ chains: there }));
            const result = await f.run();
            assert.equal(result.code, message ? 1 : 0, result.output);
            if (message) assert.match(result.output, message);
        });
    }

    await t.test("the other lists aren't there", async (context) => {
        const f = await fixture(context);
        await f.write(metadataPath, JSON.stringify({ chains: atHome }));
        const result = await f.run([metadataPath], { "INPUT_UPSTREAM-CHECKOUT-PATH": "" });
        assert.equal(result.code, 1, result.output);
        assert.match(result.output, /Could not be compared with the other lists/);
    });
});

test("an account belongs to one list", async (t) => {
    const other = `upstream/merkle-adapters/${vault}/info.json`;
    const named = (chainId) =>
        JSON.stringify({
            chains: [home, { ...base(), chainId, account: `0x${"AB".repeat(20)}` }],
        });
    for (const [name, file, content, inputs, message] of [
        [
            "another list names it",
            other,
            named(8453),
            {},
            /Is already named by another list for chain 8453/,
        ],
        ["another list names it on another chain", other, named(10), {}, null],
        ["other lists have one chain", other, JSON.stringify(emptyInfo), {}, null],
        ["its own list names it", `upstream/${metadataPath}`, named(8453), {}, null],
        [
            "another list can't be read",
            other,
            "{",
            {},
            /Could not be compared with the other lists/,
        ],
        [
            "the other lists aren't there",
            other,
            JSON.stringify(emptyInfo),
            { "INPUT_UPSTREAM-CHECKOUT-PATH": "" },
            /Could not be compared with the other lists/,
        ],
    ]) {
        await t.test(name, async (context) => {
            const f = await fixture(context);
            await f.write(metadataPath, JSON.stringify({ chains: [home, base()] }));
            await f.write(file, content);
            const result = await f.run([metadataPath], inputs);
            assert.equal(result.code, message ? 1 : 0, result.output);
            if (message) assert.match(result.output, message);
        });
    }
});

test("an account stays in the list that names it on main", async (t) => {
    const list = (...chains) => JSON.stringify({ chains: [home, ...chains] });
    const kept = new RegExp(`Must keep account ${account} on chain 8453`);
    for (const [name, main, now, inputs, message] of [
        ["its chain is dropped", list(base()), list(), {}, kept],
        ["another account takes its place", list(base()), list(base({ account: vault })), {}, kept],
        [
            "its products change",
            list(base({ account: `0x${"AB".repeat(20)}` })),
            list(base({ protocols: [{ protocol: "tokens", ids: [baseUsdc] }] })),
            {},
            null,
        ],
        ["main names no further chain", list(), list(base()), {}, null],
        ["main isn't there", list(base()), list(), { "INPUT_UPSTREAM-CHECKOUT-PATH": "" }, null],
    ]) {
        await t.test(name, async (context) => {
            const f = await fixture(context);
            await f.write(metadataPath, now);
            await f.write(`upstream/${metadataPath}`, main);
            // One list that can't be read doesn't hide what this adapter's own list says.
            if (message) await f.write(`upstream/merkle-adapters/${registry}/info.json`, "{");
            const result = await f.run([metadataPath], inputs);
            assert.equal(result.code, message ? 1 : 0, result.output);
            if (message) assert.match(result.output, message);
        });
    }
});

test("a list with one chain needs no other lists", async (t) => {
    const f = await fixture(t);
    await f.write(metadataPath, JSON.stringify(emptyInfo));
    const result = await f.run([metadataPath], { "INPUT_UPSTREAM-CHECKOUT-PATH": "" });
    assert.equal(result.code, 0, result.output);
});

test("a node of Base that doesn't answer refuses the list", async (t) => {
    const f = await fixture(t);
    f.state.baseStatus = 500;
    await f.write(
        metadataPath,
        JSON.stringify({
            chains: [home, base({ protocols: [{ protocol: "morpho_vaultv2", ids: [vault] }] })],
        }),
    );
    const result = await f.run();
    assert.equal(result.code, 1, result.output);
    assert.match(result.output, /Could not verify morpho_vaultv2 target on Base/);
});

test("Base doesn't go with a test network", async (t) => {
    const f = await fixture(t);
    await f.write(
        metadataPath,
        JSON.stringify({ chains: [{ chainId: 11155111, protocols: [] }, base()] }),
    );
    const result = await f.run([metadataPath], { "INPUT_CHAIN-ID": "11155111" });
    assert.equal(result.code, 1, result.output);
    assert.match(result.output, /Chain 8453 is not supported/);
});

test("active non-mainnet protocol targets fail without mainnet RPC reads", async (t) => {
    const f = await fixture(t);
    await f.write(
        metadataPath,
        JSON.stringify({
            chains: [
                { chainId: 11155111, protocols: [{ protocol: "lagoon", ids: [lagoonVaults[0]] }] },
            ],
        }),
    );
    const result = await f.run([metadataPath], { "INPUT_CHAIN-ID": "11155111" });
    assert.equal(result.code, 1, result.output);
    assert.match(result.output, /Cannot verify this protocol target outside Ethereum mainnet/);
    assert.equal(f.calls.length, 2);
    assert.equal(f.calls[1].params[0].to, registry);
});

test("missing configured chain is rejected before target reads", async (t) => {
    const f = await fixture(t);
    await f.write(
        metadataPath,
        JSON.stringify({
            chains: [{ chainId: 10, protocols: [{ protocol: "lagoon", ids: [lagoonVaults[0]] }] }],
        }),
    );
    const result = await f.run();
    assert.equal(result.code, 1, result.output);
    assert.match(result.output, /Must include the configured chain 1/);
    assert.equal(f.calls.length, 2);
    assert.equal(f.calls[1].params[0].to, registry);
});

test("duplicate chain errors retain the second chain ID value line", async (t) => {
    const f = await fixture(t);
    await f.write(
        metadataPath,
        '{\n  "chains": [\n    {"chainId": 1, "protocols": []},\n    {"chainId": 1, "protocols": []}\n  ]\n}\n',
    );
    const result = await f.run([metadataPath], { LOCAL_ACTION_RUN: "false" });
    assert.equal(result.code, 1, result.output);
    assert.equal(f.githubCalls.length, 1);
    assert.equal(f.githubCalls[0].body.comments[0].line, 4);
    assert.equal(f.githubCalls[0].body.comments[0].body, "Must not repeat a chain ID");
});

test("shared raw metadata corpus matches the bundled action", async (t) => {
    const corpus = JSON.parse(
        await readFile(new URL("./fixtures/merkle-schema-parity.json", import.meta.url), "utf8"),
    );
    for (const row of corpus.cases) {
        await t.test(row.name, async (context) => {
            const f = await fixture(context);
            await f.write(metadataPath, row.raw);
            const result = await f.run();
            assert.equal(result.code, row.valid ? 0 : 1, result.output);
            if (!row.valid) assert.match(result.output, /info.json.*invalid/);
        });
    }
});

test("unsupported products and execution-only integrations are not allowlisted", async (t) => {
    for (const protocol of [
        "mmev",
        "mbtc",
        "msyrupusd",
        "msyrupusdp",
        "aa_abraxas",
        "aa_bastion",
        "paretoreceipt_bastion",
        "paretoreceipt",
        "paretoreceipt_abraxas",
        "bb_abraxas",
        "bb_adaptivefrontier",
        "bb_bastion",
        "bb_falconxusdc",
        "bb_fasanara",
        "bb_rockawayx",
        "acred",
        "beqty",
        "buidl",
        "decrdx",
        "derive_v3",
        "dusd",
        "erc4626",
        "infinifi",
        "liusd",
        "liusd3w",
        "morpho_midnight",
        "said",
        "spkcc",
        "stac",
        "sthusd",
        "susd3",
        "uscc",
        "vbill",
        "pplus",
        "pareto_receipt",
        "usd3",
        "weeth",
        "wsteth",
        "liquid_lane_connector",
        "mevbtc",
        "mevusd",
        "mfarm",
        "mhypereth",
        "cow_swap",
        "liquid_lane_redeem",
    ]) {
        await t.test(protocol, async (context) => {
            const f = await fixture(context);
            await f.write(
                metadataPath,
                JSON.stringify({ chains: [{ chainId: 1, protocols: [{ protocol, ids: [] }] }] }),
            );
            const result = await f.run();
            assert.equal(result.code, 1, result.output);
            assert.match(result.output, /Add review/);
            assert.match(result.output, /allowed values/);
        });
    }
});

test("unpriced tokens are rejected even when their addresses are valid", async (t) => {
    for (const token of [
        "0x58d97b57bb95320f9a05dc918aef65434969c2b2", // MORPHO
        "0xd9fcd98c322942075a5c3860693e9f4f03aae07b", // EUL
    ]) {
        await t.test(token, async (context) => {
            const f = await fixture(context);
            await f.write(
                metadataPath,
                JSON.stringify({
                    chains: [{ chainId: 1, protocols: [{ protocol: "tokens", ids: [token] }] }],
                }),
            );
            const result = await f.run();
            assert.equal(result.code, 1, result.output);
            assert.match(result.output, /Add review/);
        });
    }
});

test("Merkl rewards require an explicit name-only declaration", async (t) => {
    for (const [name, entry, valid] of [
        ["selected", { protocol: "merkl", ids: [] }, true],
        ["request IDs", { protocol: "merkl", ids: [vault] }, false],
        ["missing IDs", { protocol: "merkl" }, false],
    ]) {
        await t.test(name, async (context) => {
            const f = await fixture(context);
            await f.write(
                metadataPath,
                JSON.stringify({ chains: [{ chainId: 1, protocols: [entry] }] }),
            );
            const result = await f.run();
            assert.equal(result.code, valid ? 0 : 1, result.output);
            if (!valid) {
                assert.match(result.output, /Add review/);
            }
        });
    }
});

test("target-based integrations require at least one identifier", async (t) => {
    for (const protocol of targetProtocols) {
        await t.test(protocol, async (context) => {
            const f = await fixture(context);
            await f.write(
                metadataPath,
                JSON.stringify({
                    chains: [
                        {
                            chainId: 1,
                            protocols: [
                                {
                                    protocol,
                                    ids: [],
                                    ...(protocol === "euler" ? { subaccounts: [0] } : {}),
                                },
                            ],
                        },
                    ],
                }),
            );
            const result = await f.run();
            assert.equal(result.code, 1, result.output);
            assert.match(result.output, /Add review/);
            assert.match(result.output, /fewer than 1 items/);
        });
    }
});

test("Euler accepts explicit owner and XOR subaccount offsets through 255", async (t) => {
    const f = await fixture(t);
    await f.write(
        metadataPath,
        JSON.stringify({
            chains: [
                {
                    chainId: 1,
                    protocols: [{ protocol: "euler", ids: [vault], subaccounts: [0, 255] }],
                },
            ],
        }),
    );
    const result = await f.run();
    assert.equal(result.code, 0, result.output);
});

test("Euler rejects invalid or missing account scope with inline feedback", async (t) => {
    const cases = [
        ["missing", undefined],
        ["null", null],
        ["empty", []],
        ["duplicate", [0, 0]],
        ["fractional", [0.5]],
        ["negative", [-1]],
        ["256", [256]],
        ["string offset", ["1"]],
        ["boolean offset", [true]],
        ["null offset", [null]],
        ["non-array", 0],
    ];
    for (const [name, subaccounts] of cases) {
        await t.test(name, async (context) => {
            const f = await fixture(context);
            await f.write(
                metadataPath,
                JSON.stringify({
                    chains: [
                        {
                            chainId: 1,
                            protocols: [{ protocol: "euler", ids: [vault], subaccounts }],
                        },
                    ],
                }),
            );
            const result = await f.run();
            assert.equal(result.code, 1, result.output);
            assert.match(result.output, /Add review/);
        });
    }
});

test("other protocols reject Euler subaccount scope", async (t) => {
    for (const protocol of ["mglobal", "tokens", "aave_v3", "morpho_blue", "morpho_vaultv2"]) {
        await t.test(protocol, async (context) => {
            const f = await fixture(context);
            const ids =
                protocol === "mglobal" ? [] : [protocol === "morpho_blue" ? marketId : usdc];
            await f.write(
                metadataPath,
                JSON.stringify({
                    chains: [{ chainId: 1, protocols: [{ protocol, ids, subaccounts: [0] }] }],
                }),
            );
            const result = await f.run();
            assert.equal(result.code, 1, result.output);
            assert.match(result.output, /Add review/);
        });
    }
});

test("Euler rejects zero and case-duplicate vault addresses", async (t) => {
    for (const [name, ids] of [
        ["zero", [`0x${"0".repeat(40)}`]],
        ["case duplicate", [usdc, `0x${usdc.slice(2).toUpperCase()}`]],
    ]) {
        await t.test(name, async (context) => {
            const f = await fixture(context);
            await f.write(
                metadataPath,
                JSON.stringify({
                    chains: [
                        { chainId: 1, protocols: [{ protocol: "euler", ids, subaccounts: [0] }] },
                    ],
                }),
            );
            const result = await f.run();
            assert.equal(result.code, 1, result.output);
            assert.match(result.output, /Add review/);
        });
    }
});

test("Euler bounds the market and subaccount product at 48 pairs", async (t) => {
    for (const [markets, accounts, code] of [
        [48, 1, 0],
        [1, 48, 0],
        [6, 8, 0],
        [7, 7, 1],
    ]) {
        await t.test(`${markets} markets by ${accounts} subaccounts`, async (context) => {
            const f = await fixture(context);
            const ids = Array.from(
                { length: markets },
                (_, i) => `0x${(i + 1).toString(16).padStart(40, "0")}`,
            );
            const subaccounts = Array.from({ length: accounts }, (_, i) => i);
            await f.write(
                metadataPath,
                JSON.stringify({
                    chains: [{ chainId: 1, protocols: [{ protocol: "euler", ids, subaccounts }] }],
                }),
            );
            const result = await f.run();
            assert.equal(result.code, code, result.output);
            if (code) assert.match(result.output, /Add review/);
        });
    }
});

test("portfolio protocols cannot be declared twice", async (t) => {
    for (const protocol of ["euler", "morpho_blue", "morpho_vaultv2", "tokens", "mglobal"]) {
        await t.test(protocol, async (context) => {
            const f = await fixture(context);
            const entry = {
                protocol,
                ids: protocol === "mglobal" ? [] : [protocol === "morpho_blue" ? marketId : usdc],
                ...(protocol === "euler" ? { subaccounts: [0] } : {}),
            };
            await f.write(
                metadataPath,
                JSON.stringify({ chains: [{ chainId: 1, protocols: [entry, entry] }] }),
            );
            const result = await f.run();
            assert.equal(result.code, 1, result.output);
            assert.match(result.output, /Add review/);
        });
    }
});

test("bounded market and vault metadata keeps the 16-target runtime bounds", async (t) => {
    for (const protocol of ["morpho_blue", "lido_lend", "morpho_vaultv2"]) {
        for (const [count, code] of [
            [16, 0],
            [17, 1],
        ]) {
            await t.test(`${protocol}: ${count} ids`, async (context) => {
                const f = await fixture(context);
                const width = allowlist[protocol].idType === "bytes32" ? 64 : 40;
                const ids = Array.from(
                    { length: count },
                    (_, i) => `0x${(i + 1).toString(16).padStart(width, "0")}`,
                );
                await f.write(
                    metadataPath,
                    JSON.stringify({ chains: [{ chainId: 1, protocols: [{ protocol, ids }] }] }),
                );
                const result = await f.run();
                assert.equal(result.code, code, result.output);
                if (code) assert.match(result.output, /Add review/);
            });
        }
    }
});

test("markets and vaults reject zero and case-duplicate identifiers", async (t) => {
    for (const [protocol, name, ids] of [
        ["morpho_blue", "zero", [`0x${"0".repeat(64)}`]],
        ["morpho_blue", "case duplicate", [marketId, `0x${marketId.slice(2).toUpperCase()}`]],
        ["lido_lend", "zero", [`0x${"0".repeat(64)}`]],
        ["lido_lend", "case duplicate", [marketId, `0x${marketId.slice(2).toUpperCase()}`]],
        ["morpho_vaultv2", "zero", [`0x${"0".repeat(40)}`]],
        ["morpho_vaultv2", "case duplicate", [usdc, `0x${usdc.slice(2).toUpperCase()}`]],
        ["lagoon", "zero", [`0x${"0".repeat(40)}`]],
        ["lagoon", "case duplicate", [usdc, `0x${usdc.slice(2).toUpperCase()}`]],
    ]) {
        await t.test(`${protocol}: ${name}`, async (context) => {
            const f = await fixture(context);
            await f.write(
                metadataPath,
                JSON.stringify({ chains: [{ chainId: 1, protocols: [{ protocol, ids }] }] }),
            );
            const result = await f.run();
            assert.equal(result.code, 1, result.output);
            assert.match(result.output, /Add review/);
        });
    }
});

test("Lagoon admits exactly the reviewed vaults without a factory lookup", async (t) => {
    assert.deepEqual(allowlist.lagoon.allowedIds, lagoonVaults);
    const ids = lagoonVaults;
    for (const [name, entry, code] of [
        [
            "arbitrary vault",
            { protocol: "lagoon", ids: ["0x1111111111111111111111111111111111111111"] },
            1,
        ],
        ["reviewed", { protocol: "lagoon", ids }, 0],
        [
            "mixed case",
            { protocol: "lagoon", ids: ids.map((id) => "0x" + id.slice(2).toUpperCase()) },
            0,
        ],
        [
            "removed vault",
            { protocol: "lagoon", ids: ["0x9e0db8f43bb91e2148b0db920e21370525cf3aab"] },
            1,
        ],
        [
            "removed vault",
            { protocol: "lagoon", ids: ["0xa5ae405242f42c47996a0c6857ff10a77f9bdee6"] },
            1,
        ],
        ["standard alias", { protocol: "erc7540", ids }, 1],
        ["asset override", { protocol: "lagoon", ids, asset: usdc }, 1],
        ["empty", { protocol: "lagoon", ids: [] }, 1],
        ["subaccounts", { protocol: "lagoon", ids, subaccounts: [0] }, 1],
    ]) {
        await t.test(name, async (context) => {
            const f = await fixture(context);
            f.state.invalidTargets = new Set(ids);
            await f.write(
                metadataPath,
                JSON.stringify({ chains: [{ chainId: 1, protocols: [entry] }] }),
            );
            const result = await f.run();
            assert.equal(result.code, code, result.output);
            // Adapter factory and membership, then one asset() read per vault.
            if (code === 0) assert.equal(f.calls.length, 2 + entry.ids.length);
        });
    }
});

test("Iris metadata accepts account-wide discovery on Ethereum only", async (t) => {
    const f = await fixture(t);
    for (const [chainId, ids, code] of [
        [1, [], 0],
        [1, [vault], 1],
        [11155111, [], 1],
    ]) {
        await f.write(
            metadataPath,
            JSON.stringify({ chains: [{ chainId, protocols: [{ protocol: "iris", ids }] }] }),
        );
        const result = await f.run();
        assert.equal(result.code, code, result.output);
    }
});

test("InfiniFi products use Ethereum token bindings and settle through iUSD and USDC", async (t) => {
    for (const [protocol, token] of Object.entries(infinifiTokens)) {
        assert.deepEqual(allowlist[protocol], {
            requiresIds: false,
            idType: "none",
            chainIds: [1],
            token,
            requires: protocol === "iusd" ? [usdc] : [infinifiTokens.iusd, usdc],
        });
    }

    const f = await fixture(t);
    const receipt = { protocol: "iusd", ids: [] };
    const locked = { protocol: "liusd4w", ids: [] };
    const cash = { protocol: "tokens", ids: [usdc] };
    for (const [chainId, protocols, expected] of [
        [1, [receipt, cash], 0],
        [1, [locked, receipt, cash], 0],
        [1, [{ ...locked, ids: [infinifiTokens.liusd4w] }, receipt, cash], 1],
        [1, [{ ...locked, subaccounts: [0] }, receipt, cash], 1],
        [1, [{ protocol: "infinifi", ids: ["liusd4w"] }, receipt, cash], 1],
        [1, [locked, { protocol: "tokens", ids: [usdc, infinifiTokens.iusd] }], 1],
        [11155111, [receipt], 1],
        [11155111, [locked], 1],
    ]) {
        const chains = [{ chainId, protocols }];
        if (chainId !== 1) chains.push({ chainId: 1, protocols: [] });
        await f.write(metadataPath, JSON.stringify({ chains }));
        const result = await f.run();
        assert.equal(result.code, expected, result.output);
    }
});

test("Mellow products require a flat Ethereum scope and their settlement asset", async (t) => {
    const f = await fixture(t);
    for (const [protocol, settlement] of [
        ["pro_eth", tokenAllowlist["1"].wsteth],
        ["earn_eth", tokenAllowlist["1"].wsteth],
        ["earn_usd", usdc],
    ]) {
        for (const [chainId, entry, includeSettlement, expected] of [
            [1, { protocol, ids: [] }, true, 0],
            [1, { protocol, ids: [] }, false, 1],
            [1, { protocol, ids: [vault] }, true, 1],
            [1, { protocol: "mellow", ids: [protocol] }, true, 1],
            [11155111, { protocol, ids: [] }, false, 1],
        ]) {
            const protocols = [entry];
            if (includeSettlement) protocols.push({ protocol: "tokens", ids: [settlement] });
            const chains = [{ chainId, protocols }];
            if (chainId !== 1) chains.push({ chainId: 1, protocols: [] });
            await f.write(metadataPath, JSON.stringify({ chains }));
            const result = await f.run();
            assert.equal(result.code, expected, `${protocol}: ${result.output}`);
        }
    }
});

test("Base 3F opts in without a manager identifier in the Ethereum adapter scope", async (t) => {
    const f = await fixture(t);
    for (const [name, chainId, ids, wallet, code] of [
        ["opt-in with Ethereum USDC", 1, [], [usdc], 0],
        ["explicit manager", 1, [vault], [usdc], 1],
        ["missing USDC", 1, [], [], 1],
        ["Base chain scope", 8453, [], [], 1],
        ["Sepolia chain scope", 11155111, [], [], 1],
    ]) {
        const entry = { protocol: "three_f_base", ids };
        const chains =
            chainId === 1
                ? [
                      {
                          chainId,
                          protocols: [
                              entry,
                              ...(wallet.length ? [{ protocol: "tokens", ids: wallet }] : []),
                          ],
                      },
                  ]
                : [
                      { chainId: 1, protocols: [] },
                      { chainId, protocols: [entry] },
                  ];
        await f.write(metadataPath, JSON.stringify({ chains }));
        const result = await f.run();
        assert.equal(result.code, code, `${name}: ${result.output}`);
    }
});

test("duplicate protocol errors retain the second protocol value line", async (t) => {
    const f = await fixture(t);
    await f.write(
        metadataPath,
        '{\n  "chains": [{"chainId": 1, "protocols": [\n    {"protocol": "mglobal", "ids": []},\n    {"protocol": "mglobal", "ids": []}\n  ]}]\n}\n',
    );
    const result = await f.run([metadataPath], { LOCAL_ACTION_RUN: "false" });
    assert.equal(result.code, 1, result.output);
    assert.equal(f.githubCalls.length, 1);
    assert.equal(f.githubCalls[0].body.comments[0].line, 4);
});

test("schema rejects malformed metadata with PR feedback", async (t) => {
    const info = (entry) => ({ chains: [{ chainId: 1, protocols: [entry] }] });
    const cases = [
        ["boolean ids", info({ protocol: "mglobal", ids: true })],
        ["string ids", info({ protocol: "mglobal", ids: vault })],
        ["null ids", info({ protocol: "mglobal", ids: null })],
        ["uppercase name", info({ protocol: "mGLOBAL", ids: [] })],
        ["unknown lowercase name", info({ protocol: "unknown_protocol", ids: [] })],
        ["hyphenated name", info({ protocol: "morpho-vaultv2", ids: [] })],
        ["empty name", info({ protocol: "", ids: [] })],
        ["short address", info({ protocol: "morpho_vaultv2", ids: ["0x123"] })],
        ["non-hex address", info({ protocol: "morpho_vaultv2", ids: [`0x${"z".repeat(40)}`] })],
        ["number target", info({ protocol: "morpho_blue", ids: [123] })],
        ["vault cannot use a market ID", info({ protocol: "morpho_vaultv2", ids: [marketId] })],
        ["pool cannot use a market ID", info({ protocol: "aave_v3", ids: [marketId] })],
        ["Blue requires a market ID", info({ protocol: "morpho_blue", ids: [vault] })],
        ["Lido Lend requires a market ID", info({ protocol: "lido_lend", ids: [vault] })],
        [
            "Lido Lend rejects subaccounts",
            info({ protocol: "lido_lend", ids: [lidoMarketId], subaccounts: [0] }),
        ],
        ["named product has no targets", info({ protocol: "mglobal", ids: [vault] })],
        ["3F discovers requests without supplied IDs", info({ protocol: "three_f", ids: [vault] })],
        ["Ember rejects unreviewed vaults", info({ protocol: "ember", ids: [vault] })],
        ["unlisted token contract", info({ protocol: "tokens", ids: [vault] })],
        ["token symbol is not an ID", info({ protocol: "tokens", ids: ["usdc"] })],
        ["token cannot use a market ID", info({ protocol: "tokens", ids: [marketId] })],
        ["duplicate token IDs", info({ protocol: "tokens", ids: [usdc, usdc] })],
        [
            "different-chain token contract",
            info({ protocol: "tokens", ids: ["0x833589fcd6edb6e08f4c7c32d4f71b54bda02913"] }),
        ],
        ["duplicate targets", info({ protocol: "morpho_vaultv2", ids: [vault, vault] })],
        ["array root", []],
        ["missing chains", {}],
        ["legacy flat map", { mglobal: [] }],
        ["extra scope field", { chains: [{ chainId: 1, protocols: [], extra: [] }] }],
        ["protocols must be an array", { chains: [{ chainId: 1, protocols: {} }] }],
        ["entry must be an object", { chains: [{ chainId: 1, protocols: ["mglobal"] }] }],
        ["missing protocol name", info({ ids: [] })],
        ["missing ids", info({ protocol: "mglobal" })],
        ["old addresses field", info({ protocol: "mglobal", addresses: [] })],
        [
            "old addresses field alongside IDs",
            info({ protocol: "mglobal", ids: [], addresses: [] }),
        ],
        ["singular address field", info({ protocol: "mglobal", address: [] })],
        ["extra entry field", info({ protocol: "mglobal", ids: [], extra: true })],
        ["protocol must be a string", info({ protocol: 123, ids: [] })],
    ];

    for (const [name, metadata] of cases) {
        await t.test(name, async (context) => {
            const f = await fixture(context);
            await f.write(metadataPath, JSON.stringify(metadata, null, 4));
            const result = await f.run();
            assert.equal(result.code, 1, result.output);
            assert.match(result.output, /Add review/);
            assert.match(result.output, /info.json.*invalid/);
        });
    }
});

test("invalid protocol names are reported on their value line", async (t) => {
    const f = await fixture(t);
    await f.write(
        metadataPath,
        '{\n    "chains": [{"chainId": 1, "protocols": [{\n        "protocol": "Invalid_Name",\n        "ids": []\n    }]}]\n}\n',
    );
    const result = await f.run();
    assert.equal(result.code, 1, result.output);
    assert.match(result.output, /line: 3/);
});

test("invalid JSON receives a PR comment", async (t) => {
    const f = await fixture(t);
    await f.write(metadataPath, '{"mglobal", "morpho_vaultv2": []}');
    const result = await f.run();
    assert.equal(result.code, 1, result.output);
    assert.match(result.output, /Add Comment/);
    assert.match(result.output, /not valid JSON/);
});

test("prototype properties cannot supply required metadata fields", async (t) => {
    const cases = [
        ["root", '{\n  "__proto__": {"chains":[{"chainId":1,"protocols":[]}]}\n}', 2],
        ["chain", '{\n  "chains": [{\n    "__proto__": {"chainId":1,"protocols":[]}\n  }]\n}', 3],
        [
            "protocol",
            '{\n  "chains": [{"chainId":1,"protocols":[{\n    "__proto__": {"protocol":"merkl","ids":[]}\n  }]}]\n}',
            3,
        ],
    ];

    for (const [name, raw, line] of cases) {
        await t.test(name, async (context) => {
            const f = await fixture(context);
            await f.write(metadataPath, raw);
            const result = await f.run([metadataPath], { LOCAL_ACTION_RUN: "false" });
            assert.equal(result.code, 1, result.output);
            const review = f.githubCalls.find((call) => call.url.endsWith("/reviews"));
            assert.ok(review);
            assert.ok(
                review.body.comments.some(
                    (comment) =>
                        comment.path === metadataPath &&
                        comment.line === line &&
                        comment.body === "Must NOT have additional properties",
                ),
            );
            assert.equal(f.calls.length, 2);
        });
    }
});

test("duplicate JSON keys receive a PR comment", async (t) => {
    const cases = [
        ["root", '{"chains":[],"chains":[{"chainId":1,"protocols":[]}]}'],
        ["array object", '{"chains":[{"chainId":10,"chainId":1,"protocols":[]}]}'],
        [
            "nested",
            '{"chains":[{"chainId":1,"protocols":[{"protocol":"midas","ids":["mglobal"],"ids":["mfone"]}]}]}',
        ],
        ["identical values", '{"chains":[{"chainId":1,"protocols":[],"protocols":[]}]}'],
        ["escaped key", String.raw`{"chains":[],"cha\u0069ns":[{"chainId":1,"protocols":[]}]}`],
    ];

    for (const [name, raw] of cases) {
        await t.test(name, async (context) => {
            const f = await fixture(context);
            await f.write(metadataPath, raw);
            const result = await f.run();
            assert.equal(result.code, 1, result.output);
            assert.match(result.output, /Add Comment/);
            assert.match(result.output, /not valid JSON/);
        });
    }
});

test("folders accept only info.json at the adapter address", async (t) => {
    const cases = [
        ["logo", `merkle-adapters/${adapter}/logo.png`],
        ["extra file", `merkle-adapters/${adapter}/extra.json`],
        ["nested file", `merkle-adapters/${adapter}/info.json/extra.json`],
        ["name identifier", "merkle-adapters/my-adapter/info.json"],
        ["short identifier", "merkle-adapters/0x123/info.json"],
    ];

    for (const [name, changedPath] of cases) {
        await t.test(name, async (context) => {
            const f = await fixture(context);
            const result = await f.run([changedPath]);
            assert.equal(result.code, 1, result.output);
            assert.match(result.output, /Add Comment/);
            assert.match(result.output, /not allowed/);
            assert.equal(f.calls.length, 0);
        });
    }
});

test("pre-existing logos are rejected when only metadata changes", async (t) => {
    const f = await fixture(t);
    await f.write(metadataPath, JSON.stringify(emptyInfo));
    await f.write(`merkle-adapters/${adapter}/logo.png`, "not a logo");
    const result = await f.run();
    assert.equal(result.code, 1, result.output);
    assert.match(result.output, /only `info.json`/);
    assert.match(result.output, /Add Comment/);
    assert.equal(f.calls.length, 0);
});

test("info.json must be a regular file", async (t) => {
    const f = await fixture(t);
    await mkdir(path.join(f.cwd, metadataPath), { recursive: true });
    const result = await f.run();
    assert.equal(result.code, 1, result.output);
    assert.match(result.output, /Add Comment/);
    assert.match(result.output, /info.json.*not found/);
    assert.equal(f.calls.length, 0);
});

test("multiple adapter folders are rejected", async (t) => {
    const f = await fixture(t);
    const result = await f.run([metadataPath, `merkle-adapters/${vault}/info.json`]);
    assert.equal(result.code, 1, result.output);
    assert.match(result.output, /Several entities/);
    assert.match(result.output, /Add Comment/);
    assert.equal(f.calls.length, 0);
});

test("adapter factory membership uses the returned factory without a registry input", async (t) => {
    for (const entityType of ["adapters", "merkle-adapters"]) {
        await t.test(entityType, async (context) => {
            const f = await fixture(context);
            f.state.factory = "0x4444444444444444444444444444444444444444";
            const infoPath = `${entityType}/${adapter}/info.json`;
            await f.write(
                infoPath,
                JSON.stringify(
                    entityType === "adapters"
                        ? { name: "Adapter", description: "Example", links: [] }
                        : emptyInfo,
                ),
            );
            if (entityType === "adapters")
                await f.write(`${entityType}/${adapter}/logo.png`, "unchanged logo");
            const result = await f.run([infoPath], { "INPUT_ADAPTER-REGISTRY": "" });
            assert.equal(result.code, 0, result.output);
            assert.deepEqual(
                f.calls.map(({ params }) => ({ to: params[0].to, data: params[0].data })),
                [
                    { to: adapter, data: "0x2dd31000" },
                    {
                        to: f.state.factory,
                        data: `0x14887c58${adapter.slice(2).padStart(64, "0")}`,
                    },
                ],
            );
        });
    }
});

test("adapter factory membership fails when FACTORY returns no data", async (t) => {
    const f = await fixture(t);
    f.state.factoryResult = "0x";
    await f.write(metadataPath, JSON.stringify(emptyInfo));
    const result = await f.run();
    assert.equal(result.code, 1, result.output);
    assert.match(result.output, /FACTORY.*returned no data/s);
    assert.equal(f.calls.length, 1);
});

test("unregistered adapter is rejected with a PR comment", async (t) => {
    const f = await fixture(t);
    f.state.registered = false;
    await f.write(metadataPath, JSON.stringify(emptyInfo));
    const result = await f.run();
    assert.equal(result.code, 1, result.output);
    assert.match(result.output, /not registered in adapter factory/);
    assert.match(result.output, /Add Comment/);
    assert.equal(f.calls.length, 2);
});

test("deleted adapter metadata skips factory and schema validation", async (t) => {
    const f = await fixture(t);
    const result = await f.run();
    assert.equal(result.code, 0, result.output);
    assert.equal(f.calls.length, 0);
});

test("ordinary adapters retain metadata and logo behavior with factory validation", async (t) => {
    const f = await fixture(t);
    const legacyPath = `adapters/${adapter}/info.json`;
    await f.write(
        legacyPath,
        JSON.stringify({ name: "Adapter", description: "Example", links: [] }),
    );
    await f.write(`adapters/${adapter}/logo.png`, "unchanged logo");
    const result = await f.run([legacyPath]);
    assert.equal(result.code, 0, result.output);
    assert.equal(f.calls.length, 2);

    await f.write(legacyPath, JSON.stringify(emptyInfo));
    const invalid = await f.run([legacyPath]);
    assert.equal(invalid.code, 1, invalid.output);
    assert.match(invalid.output, /Add review/);
});

test("networks retain configured registry validation without an adapter registry", async (t) => {
    const f = await fixture(t);
    const infoPath = `networks/${adapter}/info.json`;
    await f.write(infoPath, JSON.stringify({ name: "Network", tags: [], links: [] }));
    await f.write(`networks/${adapter}/logo.png`, "unchanged logo");
    const result = await f.run([infoPath], { "INPUT_ADAPTER-REGISTRY": "" });
    assert.equal(result.code, 0, result.output);
    assert.deepEqual(
        f.calls.map(({ params }) => ({ to: params[0].to, data: params[0].data })),
        [{ to: registry, data: `0x14887c58${adapter.slice(2).padStart(64, "0")}` }],
    );
});

test("updated image decoder accepts a 256x256 PNG", async (t) => {
    const f = await fixture(t);
    const infoPath = `adapters/${adapter}/info.json`;
    const logoPath = `adapters/${adapter}/logo.png`;
    await f.write(infoPath, JSON.stringify({ name: "Adapter", description: "Example", links: [] }));
    await f.write(logoPath, encodePng(new Image(256, 256)));
    const result = await f.run([logoPath]);
    assert.equal(result.code, 0, result.output);
});

test("updated image decoder retains dimension and file-size rejection", async (t) => {
    const cases = [
        [new Image(64, 256), /Current size is 64x256/],
        [new Image(256, 64), /Current size is 256x64/],
        [new Image(256, 256, { data: randomBytes(256 * 256 * 3) }), /maximum size is 100KB/],
    ];
    for (const [image, error] of cases) {
        await t.test(error.source, async (context) => {
            const f = await fixture(context);
            const infoPath = `adapters/${adapter}/info.json`;
            const logoPath = `adapters/${adapter}/logo.png`;
            await f.write(
                infoPath,
                JSON.stringify({ name: "Adapter", description: "Example", links: [] }),
            );
            await f.write(logoPath, encodePng(image));
            const result = await f.run([logoPath]);
            assert.equal(result.code, 1, result.output);
            assert.match(result.output, /Add Comment/);
            assert.match(result.output, error);
        });
    }
});

test("updated Actions SDK sends inline schema feedback through the GitHub API", async (t) => {
    const f = await fixture(t);
    await f.write(
        metadataPath,
        JSON.stringify({
            chains: [{ chainId: 1, protocols: [{ protocol: "mglobal", ids: [vault] }] }],
        }),
    );
    const result = await f.run([metadataPath], { LOCAL_ACTION_RUN: "false" });
    assert.equal(result.code, 1, result.output);
    assert.equal(f.githubCalls.length, 1);
    assert.equal(f.githubCalls[0].method, "POST");
    assert.equal(f.githubCalls[0].url, "/repos/symbioticfi/metadata-mainnet/pulls/1/reviews");
    assert.equal(f.githubCalls[0].body.event, "COMMENT");
    assert.equal(f.githubCalls[0].body.comments[0].path, metadataPath);
    assert.equal(f.githubCalls[0].body.comments[0].line, 1);
});

test("updated Actions SDK sends factory errors through the GitHub API", async (t) => {
    const f = await fixture(t);
    f.state.registered = false;
    await f.write(metadataPath, JSON.stringify(emptyInfo));
    const result = await f.run([metadataPath], { LOCAL_ACTION_RUN: "false" });
    assert.equal(result.code, 1, result.output);
    assert.equal(f.githubCalls.length, 1);
    assert.equal(f.githubCalls[0].method, "POST");
    assert.equal(f.githubCalls[0].url, "/repos/symbioticfi/metadata-mainnet/issues/1/comments");
    assert.match(f.githubCalls[0].body.body, /not registered/);
});

test("full-info export preserves integration arrays and omits Merkle logos", async (t) => {
    const f = await fixture(t);
    const info = {
        chains: [
            {
                chainId: 1,
                protocols: [
                    { protocol: "aa_falconxusdc", ids: [] },
                    { protocol: "mglobal", ids: [] },
                    { protocol: "morpho_vaultv2", ids: [vault] },
                    { protocol: "morpho_blue", ids: [marketId] },
                    { protocol: "euler", ids: [vault], subaccounts: [0, 255] },
                    { protocol: "tokens", ids: [usdc] },
                ],
            },
        ],
    };
    const legacyInfo = { name: "Adapter", description: "Example", links: [] };
    await f.write(metadataPath, JSON.stringify(info));
    await f.write(`merkle-adapters/${adapter}/logo.png`, "stray logo");
    await f.write(`adapters/${adapter}/info.json`, JSON.stringify(legacyInfo));
    await f.write(`adapters/${adapter}/logo.png`, "legacy logo");
    const result = await f.extract();
    assert.equal(result.code, 0, result.output);
    const output = JSON.parse(await readFile(path.join(f.cwd, "full-info.json"), "utf8"));
    assert.deepEqual(output["merkle-adapters"][adapter], { info });
    assert.deepEqual(output.adapters[adapter].info, legacyInfo);
    assert.match(output.adapters[adapter].logo, /\/adapters\/0x[0-9a-f]{40}\/logo\.png$/);
});

const aaveV3Ids = ["core", "etherfi", "lido", "horizon"];
const aaveV4Ids = [
    "0x973a023a77420ba610f06b3858ad991df6d85a08",
    "0x58131e79531cab1d52301228d1f7b842f26b9649",
    "0xba1b3d55d249692b669a164024a838309b7508af",
    "0xd8b93635b8c6d0ff98cbe90b5988e3f2d1cd9da1",
    "0x65407b940966954b23dfa3caa5c0702bb42984dc",
    "0x7ec68b5695e803e98a21a9a05d744f28b0a7753d",
    "0x94e7a5dcbe816e498b89ab752661904e2f56c485",
    "0x956d8e0a89cfa3744428c4641b5a53b56167a7f9",
    "0xbf10bdfe177de0336afd7fccf80a904e15386219",
    "0x3131fe68c4722e726fe6b2819ed68e514395b9a4",
    "0xe1900480ac69f0b296841cd01cc37546d92f35cd",
    "0x774b9655413c34809c1f1b16b654465a89ebe989",
];

test("Aave metadata admits only reviewed market names and user-position spokes", async (t) => {
    const f = await fixture(t);
    for (const protocols of [
        [{ protocol: "aave_v3", ids: ["core", "horizon"] }],
        [{ protocol: "aave_v3", ids: aaveV3Ids }],
        [{ protocol: "aave_v4", ids: aaveV4Ids }],
        [{ protocol: "aave_v4", ids: ["0x" + aaveV4Ids[0].slice(2).toUpperCase()] }],
    ]) {
        await f.write(metadataPath, JSON.stringify({ chains: [{ chainId: 1, protocols }] }));
        const result = await f.run();
        assert.equal(result.code, 0, result.output);
    }
    assert.deepEqual(allowlist.aave_v3.allowedIds, aaveV3Ids);
    assert.deepEqual(allowlist.aave_v4.allowedIds, aaveV4Ids);
});

test("Aave metadata rejects aliases, omitted or invalid IDs, and subaccounts", async (t) => {
    const f = await fixture(t);
    const cases = [
        { protocol: "aave_v3", ids: [vault] },
        { protocol: "aave_v3", ids: ["ethereum"] },
        { protocol: "aave_v3", ids: ["Core"] },
        { protocol: "aave_v3", ids: ["core", "core"] },
        { protocol: "aave_v4", ids: [aaveV4Ids[0], "0x" + aaveV4Ids[0].slice(2).toUpperCase()] },
        { protocol: "aave_v4", ids: [vault] },
        { protocol: "aave_v4", ids: ["0xB9B0b8616f6Bf6841972a52058132BE08d723155"] },
        { protocol: "aave_v4", ids: ["0x" + "0".repeat(40)] },
        // A V3 pool is not a V4 ISpoke user-position deployment.
        { protocol: "aave_v4", ids: ["0x87870bca3f3fd6335c3f4ce8392d69350b4fa4e2"] },
        ...["aave_v3", "aave_v4"].flatMap((protocol) => [
            { protocol },
            { protocol, ids: [] },
            { protocol, ids: null },
            { protocol, ids: "core" },
            { protocol, ids: [protocol === "aave_v3" ? "core" : aaveV4Ids[0]], subaccounts: [0] },
        ]),
    ];
    for (const entry of cases) {
        await f.write(
            metadataPath,
            JSON.stringify({ chains: [{ chainId: 1, protocols: [entry] }] }),
        );
        const result = await f.run();
        assert.equal(result.code, 1, JSON.stringify(entry) + result.output);
        assert.match(result.output, /info.json.*invalid/);
    }
});

test("Ember metadata selects only reviewed Ethereum vault addresses", async (t) => {
    const cases = [
        {
            name: "ember_lower",
            valid: true,
            raw: '{"chains":[{"chainId":1,"protocols":[{"protocol":"ember","ids":["0xbc5d3722376d44f3bc316c6ea61c9bd553be8cbe"]}]}]}',
        },
        {
            name: "ember_mixed",
            valid: true,
            raw: '{"chains":[{"chainId":1,"protocols":[{"protocol":"ember","ids":["0xbc5d3722376d44f3bC316C6EA61C9Bd553Be8CBe"]}]}]}',
        },
        {
            name: "ember_omitted",
            valid: true,
            raw: '{"chains":[{"chainId":1,"protocols":[]}]}',
        },
        {
            name: "ember_unknown",
            valid: false,
            raw: '{"chains":[{"chainId":1,"protocols":[{"protocol":"ember","ids":["0x1111111111111111111111111111111111111111"]}]}]}',
        },
        {
            name: "ember_zero",
            valid: false,
            raw: '{"chains":[{"chainId":1,"protocols":[{"protocol":"ember","ids":["0x0000000000000000000000000000000000000000"]}]}]}',
        },
        {
            name: "ember_nonaddress",
            valid: false,
            raw: '{"chains":[{"chainId":1,"protocols":[{"protocol":"ember","ids":["PPLUS"]}]}]}',
        },
        {
            name: "ember_short",
            valid: false,
            raw: '{"chains":[{"chainId":1,"protocols":[{"protocol":"ember","ids":["0x1234"]}]}]}',
        },
        {
            name: "ember_bytes32",
            valid: false,
            raw: '{"chains":[{"chainId":1,"protocols":[{"protocol":"ember","ids":["0xabababababababababababababababababababababababababababababababab"]}]}]}',
        },
        {
            name: "ember_duplicate",
            valid: false,
            raw: '{"chains":[{"chainId":1,"protocols":[{"protocol":"ember","ids":["0xbc5d3722376d44f3bc316c6ea61c9bd553be8cbe","0xbc5d3722376d44f3bc316c6ea61c9bd553be8cbe"]}]}]}',
        },
        {
            name: "ember_case_duplicate",
            valid: false,
            raw: '{"chains":[{"chainId":1,"protocols":[{"protocol":"ember","ids":["0xbc5d3722376d44f3bc316c6ea61c9bd553be8cbe","0xbc5d3722376d44f3bC316C6EA61C9Bd553Be8CBe"]}]}]}',
        },
        {
            name: "ember_empty",
            valid: false,
            raw: '{"chains":[{"chainId":1,"protocols":[{"protocol":"ember","ids":[]}]}]}',
        },
        {
            name: "ember_null",
            valid: false,
            raw: '{"chains":[{"chainId":1,"protocols":[{"protocol":"ember","ids":null}]}]}',
        },
        {
            name: "ember_wrong_type",
            valid: false,
            raw: '{"chains":[{"chainId":1,"protocols":[{"protocol":"ember","ids":"0xbc5d3722376d44f3bc316c6ea61c9bd553be8cbe"}]}]}',
        },
        {
            name: "ember_nonstring",
            valid: false,
            raw: '{"chains":[{"chainId":1,"protocols":[{"protocol":"ember","ids":[1]}]}]}',
        },
        {
            name: "ember_missing",
            valid: false,
            raw: '{"chains":[{"chainId":1,"protocols":[{"protocol":"ember"}]}]}',
        },
        {
            name: "ember_subaccounts_empty",
            valid: false,
            raw: '{"chains":[{"chainId":1,"protocols":[{"protocol":"ember","ids":["0xbc5d3722376d44f3bc316c6ea61c9bd553be8cbe"],"subaccounts":[]}]}]}',
        },
        {
            name: "ember_subaccounts_null",
            valid: false,
            raw: '{"chains":[{"chainId":1,"protocols":[{"protocol":"ember","ids":["0xbc5d3722376d44f3bc316c6ea61c9bd553be8cbe"],"subaccounts":null}]}]}',
        },
        {
            name: "ember_subaccounts_populated",
            valid: false,
            raw: '{"chains":[{"chainId":1,"protocols":[{"protocol":"ember","ids":["0xbc5d3722376d44f3bc316c6ea61c9bd553be8cbe"],"subaccounts":[0]}]}]}',
        },
        {
            name: "ember_unknown_field",
            valid: false,
            raw: '{"chains":[{"chainId":1,"protocols":[{"protocol":"ember","ids":["0xbc5d3722376d44f3bc316c6ea61c9bd553be8cbe"],"vault":"0xbc5d3722376d44f3bc316c6ea61c9bd553be8cbe"}]}]}',
        },
        {
            name: "ember_duplicate_protocol",
            valid: false,
            raw: '{"chains":[{"chainId":1,"protocols":[{"protocol":"ember","ids":["0xbc5d3722376d44f3bc316c6ea61c9bd553be8cbe"]},{"protocol":"ember","ids":["0xbc5d3722376d44f3bc316c6ea61c9bd553be8cbe"]}]}]}',
        },
    ];
    for (const row of cases) {
        await t.test(row.name, async (context) => {
            const f = await fixture(context);
            await f.write(metadataPath, row.raw);
            const result = await f.run();
            assert.equal(result.code, row.valid ? 0 : 1, result.output);
        });
    }
});

test("unlisted and retired Ember vaults cannot be admitted", async (t) => {
    const f = await fixture(t);
    for (const id of [
        "0x065cfaf16d4586133fbcac01c4b440f6fc0e691a",
        "0x08576b9368b9333a2e4be869ad1718c6dffd8d4b",
        "0x0b9342c15143e8f54a83f887c280a922f4c48771",
        "0x1aa36795ad2e334cab8f57adfd62df22eea7cc19",
        "0x1e739418366065f39ff42dde878004fe1e6c3982",
        "0x2b13311fd553e74b421d4ccc96e348f71e179dcf",
        "0x373152feef81cc59502da2c8de877b3d5ae2e342",
        "0x4cd2bf79c4e7335f813e9f5697eeebffee2f72c3",
        "0x51acc92414d525cea228932362b3e4705c52464b",
        "0x5c3ab21b6674fefe06891598bef757af2d1ea66a",
        "0x66b998fb71ec6b2287be7df81168de2e2820129d",
        "0x6da9b2c19adfcf73c4f5690d41e81b2afe948864",
        "0x7180c7dd24eb82db2a17740996f47e42ff0203b6",
        "0x9d5970bba8b7d488100e9851e2892fa6f7c5cf8b",
        "0xb920ed46dec7455d0caf52b357d9a9f55b4daeca",
        "0xc3aacb558afb635307b66fdb405188138576fc4c",
        "0xddde03447327d391cda265c307f8758ee365da86",
        "0xe6bb49a6f88b81476181e63b58701313336c6f94",
        "0xf3190a3ecc109f88e7947b849b281918c798a0c4",
    ]) {
        await f.write(
            metadataPath,
            JSON.stringify({
                chains: [{ chainId: 1, protocols: [{ protocol: "ember", ids: [id] }] }],
            }),
        );
        const result = await f.run();
        assert.equal(result.code, 1, id + result.output);
        assert.match(result.output, /info.json.*invalid/);
    }
});

test("all reviewed Ember vaults are selectable together", async (t) => {
    assert.equal(allowlist.ember.allowedIds.length, 8);
    const f = await fixture(t);
    await f.write(
        metadataPath,
        JSON.stringify({
            chains: [
                { chainId: 1, protocols: [{ protocol: "ember", ids: allowlist.ember.allowedIds }] },
            ],
        }),
    );
    const result = await f.run();
    assert.equal(result.code, 0, result.output);
});

test("products require every token they pay out to be listed", async (t) => {
    const token = (name) => allowlist[name].token;
    for (const [name, protocols, missing] of [
        ["iUSD without USDC", [{ protocol: "iusd", ids: [] }], [usdc]],
        [
            "liUSD without iUSD",
            [
                { protocol: "liusd13w", ids: [] },
                { protocol: "tokens", ids: [usdc] },
            ],
            [infinifiTokens.iusd],
        ],
        ["HINC without USDC", [{ protocol: "hinc", ids: [] }], [usdc]],
        [
            "HINC with USDC",
            [
                { protocol: "hinc", ids: [] },
                { protocol: "tokens", ids: [usdc] },
            ],
            [],
        ],
        ["mTBILL without USDC", [{ protocol: "mtbill", ids: [] }], [usdc]],
        [
            "mTBILL with USDC",
            [
                { protocol: "mtbill", ids: [] },
                { protocol: "tokens", ids: [usdc] },
            ],
            [],
        ],
        [
            "sUSN without USN",
            [
                { protocol: "susn", ids: [] },
                { protocol: "tokens", ids: [usdc] },
            ],
            [token("usn")],
        ],
        [
            "sUSN with the USN product",
            [
                { protocol: "susn", ids: [] },
                { protocol: "usn", ids: [] },
                { protocol: "tokens", ids: [usdc] },
            ],
            [],
        ],
        [
            "PRIME without wYLDS",
            [
                { protocol: "prime", ids: [] },
                { protocol: "tokens", ids: [usdc] },
            ],
            [token("wylds")],
        ],
        ["mRe7BTC without WBTC", [{ protocol: "mre7btc", ids: [] }], [tokenAllowlist["1"].wbtc]],
    ]) {
        await t.test(name, async (context) => {
            const f = await fixture(context);
            await f.write(metadataPath, JSON.stringify({ chains: [{ chainId: 1, protocols }] }));
            const result = await f.run();
            assert.equal(result.code, missing.length ? 1 : 0, result.output);
            for (const address of missing) {
                assert.match(
                    result.output,
                    new RegExp(`touches ${address}, which metadata must list`, "i"),
                );
            }
        });
    }
});

test("vault and market tokens must be listed", async (t) => {
    const lbtc = tokenAllowlist["1"].lbtc;
    const targets = [
        ["euler", vault, { subaccounts: [0] }],
        ["morpho_vaultv2", vault, {}],
        ["lagoon", lagoonVaults[0], {}],
        ["ember", allowlist.ember.allowedIds[0], {}],
        ["morpho_blue", marketId, {}],
        ["lido_lend", lidoMarketId, {}],
    ];
    for (const [protocol, id, extra] of targets) {
        for (const listed of [[usdc], [usdc, lbtc]]) {
            await t.test(`${protocol} with ${listed.length} listed`, async (context) => {
                const f = await fixture(context);
                f.state.assets[id.toLowerCase()] = lbtc;
                f.state.marketTokens = [usdc, lbtc];
                await f.write(
                    metadataPath,
                    JSON.stringify({
                        chains: [
                            {
                                chainId: 1,
                                protocols: [
                                    { protocol, ids: [id], ...extra },
                                    { protocol: "tokens", ids: listed },
                                ],
                            },
                        ],
                    }),
                );
                const result = await f.run();
                assert.equal(result.code, listed.includes(lbtc) ? 0 : 1, result.output);
                if (!listed.includes(lbtc)) {
                    assert.match(
                        result.output,
                        new RegExp(`touches ${lbtc}, which metadata must list`, "i"),
                    );
                }
            });
        }
    }
});

test("a selected product token satisfies a market token", async (t) => {
    const prime = allowlist.prime.token;
    for (const [name, products, code] of [
        [
            "PRIME selected",
            [
                { protocol: "prime", ids: [] },
                { protocol: "wylds", ids: [] },
            ],
            0,
        ],
        ["PRIME omitted", [], 1],
    ]) {
        await t.test(name, async (context) => {
            const f = await fixture(context);
            f.state.marketTokens = [usdc, prime];
            await f.write(
                metadataPath,
                JSON.stringify({
                    chains: [
                        {
                            chainId: 1,
                            protocols: [
                                { protocol: "morpho_blue", ids: [marketId] },
                                { protocol: "tokens", ids: [usdc] },
                                ...products,
                            ],
                        },
                    ],
                }),
            );
            const result = await f.run();
            assert.equal(result.code, code, result.output);
        });
    }
});

for (const [name, metadata, status] of [
    ["deprecated", { [vault]: { address: vault, type: "evk", deprecated: true } }, 200],
    ["unknown", { [adapter]: { address: adapter, type: "evk" } }, 200],
    ["non-EVK", { [vault]: { address: vault, type: "earn" } }, 200],
    ["unavailable", {}, 503],
    ["malformed", [], 200],
]) {
    test(`Euler ${name} vault metadata rejects admission despite canonical provenance`, async (t) => {
        const f = await fixture(t);
        f.state.eulerMetadata = metadata;
        f.state.eulerStatus = status;
        await f.write(
            metadataPath,
            JSON.stringify({
                chains: [
                    {
                        chainId: 1,
                        protocols: [{ protocol: "euler", ids: [vault], subaccounts: [0] }],
                    },
                ],
            }),
        );
        const result = await f.run();
        assert.notEqual(result.code, 0, result.output);
        assert.match(result.output, /active Euler/);
        assert.equal(
            f.calls.some((call) => call.params?.[0]?.data === "0x38d52e0f"),
            false,
        );
    });
}

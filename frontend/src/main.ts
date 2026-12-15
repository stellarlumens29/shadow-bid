/// <reference types="vite/client" />
import { ethers } from "ethers";
import { createInstance } from "@zama-fhe/relayer-sdk/web";
import { SHADOW_SALE_ABI } from "./abi";

// Zama Protocol on BNB Smart Chain testnet (chain 97) — official addresses from
// docs.zama.org chains-and-rpc (testnet group), verified 15 Dec 2026.
// relayer-sdk 0.4.5 ships no BSC preset, so the config is built explicitly.
const BscTestnetConfig = {
  aclContractAddress: "0x9Adac873Ae2f737AF011f0778305Cff0B220ac36",
  kmsContractAddress: "0x1F7CAD0c05fDED5F988683AdfDB4F242b310cdcB",
  inputVerifierContractAddress: "0xDd378841F0125656b97818d9d371e1027Df4c424",
  verifyingContractAddressDecryption: "0x5D8BD78e2ea6bbE41f26dFe9fdaEAa349e077478",
  verifyingContractAddressInputVerification: "0x483b9dE06E4E4C7D35CCf5837A1668487406D955",
  chainId: 97,
  gatewayChainId: 10901,
  relayerUrl: "https://relayer.testnet.zama.org",
};

const RPC_URL = "https://bsc-testnet-rpc.publicnode.com";
const BSC_TESTNET_CHAIN_ID = 97n;
// Set at build time: VITE_CONTRACT_ADDRESS=0x... npm run build
const CONTRACT_ADDRESS =
  (import.meta.env.VITE_CONTRACT_ADDRESS as string | undefined) ||
  "0x0000000000000000000000000000000000000000";

const $ = (id: string) => document.getElementById(id) as HTMLElement;
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

const readProvider = new ethers.JsonRpcProvider(RPC_URL);
const readContract = new ethers.Contract(CONTRACT_ADDRESS, SHADOW_SALE_ABI, readProvider);

let signer: ethers.Signer | null = null;
let userAddress = "";
let sdk: Awaited<ReturnType<typeof createInstance>> | null = null;
let salesCache: number[] = [];
let isDemoWallet = false;

function setStatus(el: HTMLElement, msg: string, kind: "" | "err" | "ok" = "") {
  el.textContent = msg;
  el.className = `status ${kind}`;
}

async function getSdk() {
  if (!sdk) sdk = await createInstance({ ...BscTestnetConfig, network: RPC_URL });
  return sdk;
}

type Eip1193 = {
  request: (args: { method: string; params?: unknown }) => Promise<unknown>;
  on?: (event: string, handler: (...args: unknown[]) => void) => void;
  isMetaMask?: boolean;
  isRabby?: boolean;
  providers?: Eip1193[];
};

// EIP-6963 wallet discovery: several extensions can fight over
// window.ethereum, and the winner is not always a usable wallet.
const discovered: { name: string; provider: Eip1193 }[] = [];
window.addEventListener("eip6963:announceProvider", (e) => {
  const detail = (e as CustomEvent).detail as { info?: { name?: string }; provider?: Eip1193 };
  if (detail?.provider && !discovered.some((d) => d.provider === detail.provider)) {
    discovered.push({ name: detail.info?.name || "wallet", provider: detail.provider });
  }
});
window.dispatchEvent(new Event("eip6963:requestProvider"));

function pickWallet(): Eip1193 | null {
  const rank = (name: string) =>
    /metamask/i.test(name) ? 0 : /rabby/i.test(name) ? 1 : /trust/i.test(name) ? 2 : 3;
  if (discovered.length) return [...discovered].sort((a, b) => rank(a.name) - rank(b.name))[0].provider;
  const eth = (window as unknown as { ethereum?: Eip1193 }).ethereum;
  if (!eth) return null;
  if (eth.providers?.length) {
    return eth.providers.find((p) => p.isMetaMask) || eth.providers.find((p) => p.isRabby) || eth.providers[0];
  }
  return eth;
}

function walletError(e: unknown): string {
  const err = e as { code?: number; message?: string };
  if (err?.code === 4001) return "Connection rejected in the wallet — tap Connect wallet and approve.";
  if (err?.code === -32002) return "A wallet request is already open — open MetaMask/Rabby and approve it, then tap Connect again.";
  return `Connect failed: ${err?.message || String(e)}`;
}

let connecting = false;
async function connect() {
  if (connecting) return;
  const btn = $("connectBtn") as HTMLButtonElement;
  const eth = pickWallet();
  if (!eth) {
    // Phone browsers have no injected wallet: send the user into the
    // MetaMask app browser, where window.ethereum exists.
    const dapp = `https://metamask.app.link/dapp/${location.host}${location.pathname}`;
    const link = $("metamaskLink") as HTMLAnchorElement;
    link.href = dapp;
    link.style.display = "";
    setStatus($("appStatus"), "No wallet in this browser — tap Use demo wallet to connect instantly, or Open in MetaMask.", "err");
    return;
  }
  connecting = true;
  btn.disabled = true;
  btn.textContent = "Connecting…";
  try {
    // 1. Authorize the account FIRST. Switching chain before authorization
    //    fails with 4100 on several wallets — that was the old bug.
    const accounts = (await eth.request({ method: "eth_requestAccounts" })) as string[];
    if (!accounts?.length) throw new Error("Wallet returned no account.");
    // 2. Switch to BSC testnet, adding it if the wallet does not know it.
    const chainId = (await eth.request({ method: "eth_chainId" })) as string;
    if (parseInt(chainId, 16) !== 97) {
      try {
        await eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: "0x61" }] });
      } catch (switchErr) {
        if ((switchErr as { code?: number })?.code === 4001) throw switchErr;
        await eth.request({
          method: "wallet_addEthereumChain",
          params: [{
            chainId: "0x61",
            chainName: "BNB Smart Chain Testnet",
            nativeCurrency: { name: "tBNB", symbol: "tBNB", decimals: 18 },
            rpcUrls: [RPC_URL],
            blockExplorerUrls: ["https://testnet.bscscan.com"],
          }],
        });
        await eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: "0x61" }] });
      }
    }
    // 3. Fresh provider/signer AFTER the switch so ethers sees chain 97.
    const provider = new ethers.BrowserProvider(eth as ethers.Eip1193Provider);
    const network = await provider.getNetwork();
    if (network.chainId !== BSC_TESTNET_CHAIN_ID) {
      throw new Error(`Wallet is on chain ${network.chainId}, need BSC testnet (97). Switch network in the wallet and tap Connect again.`);
    }
    signer = await provider.getSigner(accounts[0]);
    userAddress = await signer.getAddress();
    btn.textContent = short(userAddress);
    const badge = $("networkBadge");
    badge.textContent = "BSC testnet · connected";
    badge.classList.add("ok");
    setStatus($("appStatus"), `Connected as ${userAddress}`, "ok");
    eth.on?.("accountsChanged", () => location.reload());
    eth.on?.("chainChanged", () => location.reload());
    await loadSales();
  } catch (e) {
    signer = null;
    userAddress = "";
    btn.textContent = "Connect wallet";
    setStatus($("appStatus"), walletError(e), "err");
  } finally {
    connecting = false;
    btn.disabled = false;
  }
}


const DEMO_KEY_STORAGE = "shadowsale:demo-wallet-key";
async function refreshDemoBalance() {
  if (!isDemoWallet || !userAddress) return;
  try {
    const bal = await readProvider.getBalance(userAddress);
    $("demoBalance").textContent = ethers.formatEther(bal);
  } catch { /* balance refresh is best-effort */ }
}
async function connectDemo() {
  try {
    let pk = localStorage.getItem(DEMO_KEY_STORAGE);
    let wallet: ethers.Wallet | ethers.HDNodeWallet;
    if (pk) {
      wallet = new ethers.Wallet(pk);
    } else {
      wallet = ethers.Wallet.createRandom();
      pk = wallet.privateKey;
      // Burner key stays in this browser's localStorage only, never sent anywhere.
      localStorage.setItem(DEMO_KEY_STORAGE, pk);
    }
    signer = wallet.connect(readProvider);
    userAddress = wallet.address;
    isDemoWallet = true;
    const badge = $("networkBadge");
    badge.textContent = "BSC testnet \u00b7 demo wallet";
    badge.classList.add("ok");
    ($("connectBtn") as HTMLButtonElement).textContent = short(userAddress);
    ($("demoBtn") as HTMLButtonElement).textContent = "Demo wallet connected";
    $("demoPanel").style.display = "";
    $("demoAddr").textContent = userAddress;
    await refreshDemoBalance();
    setStatus($("appStatus"), `Connected with demo wallet ${userAddress} \u2014 fund it with tBNB from the faucet to send transactions.`, "ok");
    await loadSales();
  } catch (e) {
    setStatus($("appStatus"), `Demo wallet failed: ${(e as Error).message}`, "err");
  }
}

function fmtCountdown(deadline: bigint): string {
  const left = Number(deadline) * 1000 - Date.now();
  if (left <= 0) return "ended";
  const m = Math.floor(left / 60000);
  const s = Math.floor((left % 60000) / 1000);
  return `${m}m ${s}s left`;
}

async function loadSales() {
  void refreshDemoBalance();
  const box = $("rounds");
  if (CONTRACT_ADDRESS.startsWith("0x0000")) {
    box.innerHTML = `<p class="muted">Contract address not set yet — this build is waiting for the BSC testnet deployment.</p>`;
    ($("contractAddr") as HTMLElement).textContent = "not deployed yet";
    return;
  }
  ($("contractAddr") as HTMLElement).textContent = CONTRACT_ADDRESS;
  try {
    const count = Number(await readContract.saleCount());
    salesCache = Array.from({ length: count }, (_, i) => i).reverse();
    if (count === 0) {
      box.innerHTML = `<p class="muted">No sales yet — open the first allocation sale above.</p>`;
      return;
    }
    box.innerHTML = "";
    for (const id of salesCache) {
      const el = await renderSale(id);
      box.appendChild(el);
    }
  } catch (e) {
    setStatus($("appStatus"), `Failed to load sales: ${(e as Error).message}`, "err");
  }
}

async function renderSale(id: number): Promise<HTMLElement> {
  const r = await readContract.getSale(id);
  const [creator, prize, deadline, bidderCount, resolutionRequested, resolved, winner, winningBid, claimed, slotCount, tokenSymbol] = r as unknown as [
    string, bigint, bigint, bigint, boolean, boolean, string, number, boolean, number, string,
  ];
  const bidders: string[] = await readContract.getParticipants(id);
  const myBid = userAddress
    ? localStorage.getItem(`shadowsale:sale:${id}:${userAddress.toLowerCase()}`)
    : null;

  const el = document.createElement("div");
  el.className = "round";
  const status = resolved ? "done" : resolutionRequested ? "ended" : Date.now() < Number(deadline) * 1000 ? "open" : "ended";
  const statusLabel = resolved
    ? claimed ? "resolved · claimed" : "resolved · allocation waiting"
    : resolutionRequested
      ? "resolving…"
      : status === "open"
        ? "open for sealed bids"
        : "ended · needs resolve";

  el.innerHTML = `
    <header><h3>Sale #${id} · ${tokenSymbol} · ${slotCount} slots</h3><span class="pill ${status}">${statusLabel}</span></header>
    <div class="kv">
      <span>Allocation credit <b>${ethers.formatEther(prize)} tBNB</b></span>
      <span>Deadline <b>${new Date(Number(deadline) * 1000).toLocaleString()}</b> · ${fmtCountdown(deadline)}</span>
      <span>Participants <b>${bidderCount}</b></span>
      <span>Issuer <b>${short(creator)}</b></span>
    </div>
    ${
      resolved
        ? winner === ethers.ZeroAddress
          ? `<p>Winner: <b>nobody</b> — the issuer floor (or no eligible bid) won. The credit returns to the issuer.</p>`
          : `<p>Winner: <span class="winner">${short(winner)}</span> with sealed price <span class="winner">${winningBid}</span></p>`
        : ""
    }
    <div class="bidders">
      ${bidders
        .map((b, i) => {
          const who = b === ethers.ZeroAddress ? "issuer floor (sealed)" : short(b);
          const you = b.toLowerCase() === userAddress.toLowerCase() ? " (you)" : "";
          const val =
            resolved && winner.toLowerCase() === b.toLowerCase() && b !== ethers.ZeroAddress
              ? `price ${winningBid}`
              : "price sealed";
          const mine = myBid && b.toLowerCase() === userAddress.toLowerCase() ? ` · your sealed price: ${myBid} (only you see this)` : "";
          return `<div>#${i} ${who}${you} — ${val}${mine}</div>`;
        })
        .join("") || "<div>No sealed bids yet.</div>"}
    </div>
    <div class="actions"></div>`;

  const actions = el.querySelector(".actions") as HTMLElement;

  if (!resolved && status === "open") {
    const input = document.createElement("input");
    input.type = "number";
    input.min = "1";
    input.max = "1000";
    input.placeholder = "your sealed price 1–1000";
    const btn = document.createElement("button");
    btn.className = "btn primary small";
    btn.textContent = "Seal price bid";
    btn.onclick = () => placeBid(id, Number(input.value), el);
    actions.append(input, btn);
  }
  if (!resolved && status === "ended" && !resolutionRequested) {
    const btn = document.createElement("button");
    btn.className = "btn small";
    btn.textContent = "Resolve sale";
    btn.onclick = () => resolveSale(id, el);
    actions.append(btn);
  }
  if (resolutionRequested && !resolved) {
    const btn = document.createElement("button");
    btn.className = "btn primary small";
    btn.textContent = "Finalize (public decrypt)";
    btn.onclick = () => finalizeSale(id, el);
    actions.append(btn);
  }
  if (resolved && !claimed) {
    const canClaim =
      userAddress &&
      (winner.toLowerCase() === userAddress.toLowerCase() ||
        (winner === ethers.ZeroAddress && creator.toLowerCase() === userAddress.toLowerCase()));
    if (canClaim) {
      const btn = document.createElement("button");
      btn.className = "btn primary small";
      btn.textContent = winner === ethers.ZeroAddress ? "Reclaim credit" : "Claim allocation";
      btn.onclick = () => claimAllocation(id, el);
      actions.append(btn);
    } else {
      const note = document.createElement("span");
      note.className = "muted";
      note.textContent = "Allocation credit is waiting for the winner to claim.";
      actions.append(note);
    }
  }
  return el;
}

async function needSigner(el: HTMLElement): Promise<ethers.Signer | null> {
  if (!signer) {
    await connect();
    if (!signer) await connectDemo();
  }
  if (!signer) return null;
  void el;
  return signer;
}

async function placeBid(saleId: number, value: number, el: HTMLElement) {
  const s = await needSigner(el);
  if (!s) return;
  if (!Number.isInteger(value) || value < 1 || value > 1000) {
    setStatus($("appStatus"), "Sealed price must be a whole number from 1 to 1000.", "err");
    return;
  }
  try {
    setStatus($("appStatus"), "Encrypting your sealed price in the browser…");
    const inst = await getSdk();
    const input = inst.createEncryptedInput(CONTRACT_ADDRESS, userAddress);
    input.add32(value);
    const enc = await input.encrypt();
    const c = new ethers.Contract(CONTRACT_ADDRESS, SHADOW_SALE_ABI, s);
    setStatus($("appStatus"), "Sending sealed price bid… (the chain only ever sees a ciphertext)");
    const tx = await c.placeSealedBid(saleId, enc.handles[0], enc.inputProof);
    await tx.wait();
    localStorage.setItem(`shadowsale:sale:${saleId}:${userAddress.toLowerCase()}`, String(value));
    setStatus($("appStatus"), `Price sealed. Nobody can see it — no front-running, no whale-copying — not even the contract.`, "ok");
    await loadSales();
  } catch (e) {
    setStatus($("appStatus"), `Sealed bid failed: ${(e as Error).message}`, "err");
  }
}

async function resolveSale(saleId: number, el: HTMLElement) {
  const s = await needSigner(el);
  if (!s) return;
  try {
    setStatus($("appStatus"), "Resolving — the contract finds the highest unique sealed price homomorphically…");
    const c = new ethers.Contract(CONTRACT_ADDRESS, SHADOW_SALE_ABI, s);
    const tx = await c.resolve(saleId);
    await tx.wait();
    setStatus($("appStatus"), "Resolved on-chain. Now finalize to publicly decrypt the winning allocation.", "ok");
    await loadSales();
  } catch (e) {
    setStatus($("appStatus"), `Resolve failed: ${(e as Error).message}`, "err");
  }
}

async function finalizeSale(saleId: number, el: HTMLElement) {
  const s = await needSigner(el);
  if (!s) return;
  try {
    setStatus($("appStatus"), "Asking the relayer to publicly decrypt the winning allocation (KMS proof)…");
    const inst = await getSdk();
    const cRead = new ethers.Contract(CONTRACT_ADDRESS, SHADOW_SALE_ABI, readProvider);
    const [bidHandle, indexHandle] = await cRead.getResultHandles(saleId);
    const decrypted = await inst.publicDecrypt([bidHandle, indexHandle]);
    const c = new ethers.Contract(CONTRACT_ADDRESS, SHADOW_SALE_ABI, s);
    const tx = await c.finalizeResolution(saleId, decrypted.abiEncodedClearValues, decrypted.decryptionProof);
    await tx.wait();
    setStatus($("appStatus"), "Winner finalized and verified on-chain.", "ok");
    await loadSales();
  } catch (e) {
    setStatus($("appStatus"), `Finalize failed: ${(e as Error).message}`, "err");
  }
}

async function claimAllocation(saleId: number, el: HTMLElement) {
  const s = await needSigner(el);
  if (!s) return;
  try {
    const c = new ethers.Contract(CONTRACT_ADDRESS, SHADOW_SALE_ABI, s);
    const tx = await c.claimAllocation(saleId);
    await tx.wait();
    setStatus($("appStatus"), "Allocation credit claimed.", "ok");
    await loadSales();
  } catch (e) {
    setStatus($("appStatus"), `Claim failed: ${(e as Error).message}`, "err");
  }
}

async function createSale() {
  const s = await needSigner($("createCard"));
  if (!s) return;
  const prizeEth = ($("prizeInput") as HTMLInputElement).value;
  const durationMin = Number(($("durationInput") as HTMLInputElement).value);
  const reserveRaw = ($("reserveInput") as HTMLInputElement).value;
  const statusEl = $("createStatus");
  try {
    if (!prizeEth || Number(prizeEth) <= 0) throw new Error("Allocation credit must be more than 0 tBNB.");
    if (!Number.isInteger(durationMin) || durationMin < 1) throw new Error("Duration must be at least 1 minute.");
    const hasReserve = reserveRaw !== "";
    let reserveHandle = ethers.ZeroHash;
    let reserveProof = "0x";
    if (hasReserve) {
      const rv = Number(reserveRaw);
      if (!Number.isInteger(rv) || rv < 1 || rv > 1000) throw new Error("Floor price must be 1–1000.");
      setStatus(statusEl, "Encrypting the issuer floor price…");
      const inst = await getSdk();
      const input = inst.createEncryptedInput(CONTRACT_ADDRESS, userAddress);
      input.add32(rv);
      const enc = await input.encrypt();
      reserveHandle = ethers.hexlify(enc.handles[0]);
      reserveProof = ethers.hexlify(enc.inputProof);
    }
    const c = new ethers.Contract(CONTRACT_ADDRESS, SHADOW_SALE_ABI, s);
    setStatus(statusEl, "Opening sale…");
    const slotCount = Number(($("slotInput") as HTMLInputElement).value) || 100;
    const tokenSymbol = (($("tokenInput") as HTMLInputElement).value || "SHDW").slice(0, 12);
    const tx = await c.createSale(durationMin * 60, slotCount, tokenSymbol, hasReserve, reserveHandle, reserveProof, {
      value: ethers.parseEther(prizeEth),
    });
    await tx.wait();
    setStatus(statusEl, "Sale opened.", "ok");
    await loadSales();
  } catch (e) {
    setStatus(statusEl, `Open sale failed: ${(e as Error).message}`, "err");
  }
}

$("connectBtn").addEventListener("click", connect);
$("demoBtn").addEventListener("click", connectDemo);
$("copyDemoBtn").addEventListener("click", async () => { if (userAddress) { await navigator.clipboard.writeText(userAddress); setStatus($("appStatus"), "Demo wallet address copied.", "ok"); } });
$("createBtn").addEventListener("click", createSale);
$("refreshBtn").addEventListener("click", loadSales);
setInterval(loadSales, 20000);
loadSales();

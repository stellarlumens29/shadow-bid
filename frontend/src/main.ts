/// <reference types="vite/client" />
import { ethers } from "ethers";
import { createInstance } from "@zama-fhe/relayer-sdk/web";
import { SHADOW_SALE_ABI } from "./abi";
import { initVaultScene, vaultBurst, vaultFlare } from "./scene";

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


function setConnectLabel(label: string) {
  const t = document.getElementById("connectToggle");
  if (t) t.textContent = label;
}
function closeConnectSheet() {
  const sheet = document.getElementById("connectSheet");
  const toggle = document.getElementById("connectToggle");
  if (sheet) sheet.hidden = true;
  toggle?.setAttribute("aria-expanded", "false");
}

function setStatus(el: HTMLElement, msg: string, kind: "" | "err" | "ok" = "") {
  el.textContent = msg;
  el.className = `status ${kind}`;
  if (msg) logCipher(msg);
}
function logCipher(msg: string) {
  const box = document.getElementById("cipherLog");
  if (!box) return;
  const line = document.createElement("div");
  line.textContent = `${new Date().toLocaleTimeString()}  ${msg}`;
  box.prepend(line);
  while (box.children.length > 8) box.lastChild?.remove();
}
function scramble(value: number): string {
  let seed = value * 2654435761 >>> 0;
  let out = "0x";
  for (let i = 0; i < 40; i++) { seed = (seed * 1664525 + 1013904223) >>> 0; out += "0123456789abcdef"[seed % 16]; }
  return out;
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
  // Rabby first: it is the wallet actually in use, and when Rabby and
  // MetaMask are both installed the prompt must go to Rabby, not MetaMask.
  const rank = (name: string) =>
    /rabby/i.test(name) ? 0 : /metamask/i.test(name) ? 1 : /trust/i.test(name) ? 2 : 3;
  if (discovered.length) return [...discovered].sort((a, b) => rank(a.name) - rank(b.name))[0].provider;
  const eth = (window as unknown as { ethereum?: Eip1193 }).ethereum;
  if (!eth) return null;
  if (eth.providers?.length) {
    // isRabby before isMetaMask: Rabby also flags isMetaMask for compat,
    // so checking MetaMask first can hand the prompt to the wrong wallet.
    return eth.providers.find((p) => p.isRabby) || eth.providers.find((p) => p.isMetaMask) || eth.providers[0];
  }
  return eth;
}

function walletError(e: unknown): string {
  const err = e as { code?: number; message?: string };
  if (err?.code === 4001) return "Connection rejected in the wallet — tap Connect wallet and approve.";
  if (err?.code === -32002) return "A wallet request is already open — open MetaMask/Rabby and approve it, then tap Connect again.";
  return `Connect failed: ${err?.message || String(e)}`;
}

// Mobile wallet prompts and public RPCs can hang forever without ever
// resolving or rejecting. Every connect-path await gets a hard timeout so
// the UI can never sit on "Connecting…" indefinitely.
function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    p,
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new Error(`${label} timed out after ${Math.round(ms / 1000)}s — check your connection / wallet app and tap Connect again.`)), ms),
    ),
  ]);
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
  const btnHtml = btn.innerHTML;
  btn.textContent = "Connecting… approve in your wallet app";
  setConnectLabel("Connecting…");
  try {
    // 1. Authorize the account FIRST. Switching chain before authorization
    //    fails with 4100 on several wallets — that was the old bug.
    //    On phones this request can pend forever inside the wallet app
    //    without surfacing a prompt, hence the timeout.
    const accounts = (await withTimeout(
      eth.request({ method: "eth_requestAccounts" }),
      45000,
      "Wallet approval",
    )) as string[];
    if (!accounts?.length) throw new Error("Wallet returned no account.");
    // 2. Switch to BSC testnet, adding it if the wallet does not know it.
    const chainId = (await withTimeout(eth.request({ method: "eth_chainId" }), 15000, "Wallet chain check")) as string;
    if (parseInt(chainId, 16) !== 97) {
      try {
        await withTimeout(eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: "0x61" }] }), 45000, "Network switch");
      } catch (switchErr) {
        if ((switchErr as { code?: number })?.code === 4001) throw switchErr;
        // A timed-out switch may still have a prompt pending in the wallet;
        // stacking an add-chain prompt on top only wedges it further.
        if (/timed out/i.test((switchErr as Error)?.message || "")) throw switchErr;
        await withTimeout(
          eth.request({
            method: "wallet_addEthereumChain",
            params: [{
              chainId: "0x61",
              chainName: "BNB Smart Chain Testnet",
              nativeCurrency: { name: "tBNB", symbol: "tBNB", decimals: 18 },
              rpcUrls: [RPC_URL],
              blockExplorerUrls: ["https://testnet.bscscan.com"],
            }],
          }),
          45000,
          "Add BSC testnet network",
        );
        await withTimeout(eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: "0x61" }] }), 45000, "Network switch");
      }
    }
    // 3. Fresh provider/signer AFTER the switch so ethers sees chain 97.
    const provider = new ethers.BrowserProvider(eth as ethers.Eip1193Provider);
    const network = await withTimeout(provider.getNetwork(), 15000, "Wallet network check");
    if (network.chainId !== BSC_TESTNET_CHAIN_ID) {
      throw new Error(`Wallet is on chain ${network.chainId}, need BSC testnet (97). Switch network in the wallet and tap Connect again.`);
    }
    signer = await withTimeout(provider.getSigner(accounts[0]), 15000, "Wallet signer");
    userAddress = await withTimeout(signer.getAddress(), 15000, "Wallet address");
    setConnectLabel(short(userAddress));
    const badge = $("networkBadge");
    badge.textContent = "BSC testnet · connected";
    badge.classList.add("ok");
    setStatus($("appStatus"), `Connected as ${userAddress}`, "ok");
    eth.on?.("accountsChanged", () => location.reload());
    eth.on?.("chainChanged", () => location.reload());
    void loadSales();
  } catch (e) {
    signer = null;
    userAddress = "";
    setConnectLabel("Connect");
    setStatus($("appStatus"), walletError(e), "err");
  } finally {
    connecting = false;
    btn.disabled = false;
    btn.innerHTML = btnHtml;
  }
}


const DEMO_KEY_STORAGE = "shadowsale:demo-wallet-key";
async function refreshDemoBalance() {
  if (!isDemoWallet || !userAddress) return;
  try {
    const bal = await withTimeout(readProvider.getBalance(userAddress), 10000, "Balance check");
    $("demoBalance").textContent = ethers.formatEther(bal);
  } catch { /* balance refresh is best-effort */ }
}
let demoConnecting = false;
async function connectDemo() {
  if (demoConnecting) return;
  demoConnecting = true;
  setConnectLabel("Connecting…");
  try {
    // localStorage can throw (private mode, storage blocked) — the demo
    // wallet must still connect in-memory instead of dying silently.
    let pk: string | null = null;
    try { pk = localStorage.getItem(DEMO_KEY_STORAGE); } catch { /* in-memory only */ }
    let wallet: ethers.Wallet | ethers.HDNodeWallet;
    if (pk) {
      wallet = new ethers.Wallet(pk);
    } else {
      wallet = ethers.Wallet.createRandom();
      pk = wallet.privateKey;
      // Burner key stays in this browser's localStorage only, never sent anywhere.
      try { localStorage.setItem(DEMO_KEY_STORAGE, pk); } catch { /* in-memory only */ }
    }
    signer = wallet.connect(readProvider);
    userAddress = wallet.address;
    isDemoWallet = true;
    const badge = $("networkBadge");
    badge.textContent = "BSC testnet \u00b7 demo wallet";
    badge.classList.add("ok");
    setConnectLabel(short(userAddress));
    closeConnectSheet();
    /* demo toast shows state */
    $("demoPanel").style.display = "";
    $("demoAddr").textContent = userAddress;
    setStatus($("appStatus"), `Connected with demo wallet ${userAddress} \u2014 fund it with tBNB from the faucet to send transactions.`, "ok");
    // Network work runs in the background: a slow/hung RPC must never
    // block or undo the connected state above.
    void refreshDemoBalance();
    void loadSales();
  } catch (e) {
    setConnectLabel("Connect");
    setStatus($("appStatus"), `Demo wallet failed: ${(e as Error).message}`, "err");
  } finally {
    demoConnecting = false;
  }
}

function fmtCountdown(deadline: bigint): string {
  const left = Math.max(0, Number(deadline) * 1000 - Date.now());
  const h = Math.floor(left / 3600000), m = Math.floor(left % 3600000 / 60000), s = Math.floor(left % 60000 / 1000);
  return [h, m, s].map((n) => String(n).padStart(2, "0")).join(":");
}

let loadingSales = false;
async function loadSales() {
  if (loadingSales) return;
  loadingSales = true;
  try {
    await loadSalesInner();
  } finally {
    loadingSales = false;
  }
}
async function loadSalesInner() {
  void refreshDemoBalance();
  const box = $("rounds");
  if (CONTRACT_ADDRESS.startsWith("0x0000")) {
    box.innerHTML = `<div class="state-card"><p class="kicker">ERROR</p><p>Contract address not set yet — this build is waiting for the BSC testnet deployment.</p></div>`;
    ($("contractAddr") as HTMLElement).textContent = "not deployed yet";
    return;
  }
  ($("contractAddr") as HTMLElement).textContent = CONTRACT_ADDRESS;
  try {
    const count = Number(await withTimeout(readContract.saleCount(), 15000, "Sale register read"));
    salesCache = Array.from({ length: count }, (_, i) => i).reverse();
    if (count === 0) {
      box.innerHTML = `<div class="state-card"><p class="kicker">EMPTY VAULT</p><p>The vault is sealed. Open the first sale.</p></div>`;
      return;
    }
    box.innerHTML = "";
    for (const id of salesCache) {
      const el = await renderSale(id);
      box.appendChild(el);
    }
  } catch (e) {
    if (!box.querySelector(".round")) box.innerHTML = `<div class="state-card"><p class="kicker">ERROR — RPC UNREACHABLE</p><p>Could not read the sale register. Check your connection and tap Refresh.</p></div>`;
    // Never clobber the "Connected …" confirmation with a register error.
    if (!userAddress) setStatus($("appStatus"), `Failed to load sales: ${(e as Error).message}`, "err");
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

  const phase = resolved ? 3 : resolutionRequested || status === "ended" ? 2 : 0;
  const slotVisual = Math.min(Number(slotCount), 50);
  const filled = Math.min(Number(bidderCount), slotVisual);
  el.innerHTML = `
    <header><div><p class="kicker">SALE #${id} / DOSSIER</p><h3>${tokenSymbol} allocation</h3></div><span class="pill ${status}">${statusLabel}</span></header>
    <div class="sale-rail">${["01 Seal","02 Compute","03 Reveal","04 Claim"].map((x,i)=>`<span class="${i===phase?"on":""}">${x}</span>`).join("")}</div>
    <div class="countdown" data-deadline="${deadline}">${status === "open" ? fmtCountdown(deadline) : "00:00:00"}</div><p class="countdown-label">${status === "open" ? "UNTIL THE VAULT CLOSES" : statusLabel.toUpperCase()}</p>
    <div class="slot-blocks" aria-label="${slotCount} slots">${Array.from({length:slotVisual},(_,i)=>`<i class="${i<filled?"filled":""}"></i>`).join("")}</div>
    <div class="kv">
      <span>Allocation credit<b>${ethers.formatEther(prize)} tBNB</b></span>
      <span>Slots<b>${slotCount}</b></span>
      <span>Participants<b>${bidderCount}</b></span>
      <span>Issuer<b>${short(creator)}</b></span>
      <span>Deadline<b>${new Date(Number(deadline) * 1000).toLocaleString()}</b></span>
      <span>Issuer floor<b>██████ sealed</b></span>
    </div>
    <div class="fhe-viz" aria-hidden="true">${"<i></i>".repeat(18)}</div>
    ${
      resolved
        ? winner === ethers.ZeroAddress
          ? `<div class="winner-box">No allocation — the sealed floor won. Credit returns to the issuer.</div><span class="sealed-forever">SEALED FOREVER</span>`
          : `<div class="winner-box">WINNER <span class="winner">${short(winner)}</span> · PRICE <span class="winner">${winningBid}</span></div><span class="sealed-forever">LOSERS SEALED FOREVER</span>`
        : ""
    }
    <p class="kicker">CIPHER LEDGER — PARTICIPANTS</p>
    <div class="bidders">
      ${bidders
        .map((b, i) => {
          const who = b === ethers.ZeroAddress ? "issuer floor" : short(b);
          const you = b.toLowerCase() === userAddress.toLowerCase() ? " (you)" : "";
          const val = resolved && winner.toLowerCase() === b.toLowerCase() && b !== ethers.ZeroAddress ? `PRICE ${winningBid}` : `<span class="sealed-stamp">SEALED</span>`;
          const mine = myBid && b.toLowerCase() === userAddress.toLowerCase() ? ` · your price ${myBid} (only you)` : "";
          return `<div><span>#${i} ${who}${you}${mine}</span><span>${val}</span></div>`;
        })
        .join("") || "<div><span>No sealed bids yet.</span><span class=\"sealed-stamp\">EMPTY</span></div>"}
    </div>
    <div class="actions"></div>`;

  const actions = el.querySelector(".actions") as HTMLElement;

  if (!resolved && status === "open") {
    const row = document.createElement("div"); row.className = "aperture-wrap";
    const dial = document.createElement("div");
    dial.className = "aperture"; dial.tabIndex = 0; dial.setAttribute("role", "slider");
    dial.setAttribute("aria-label", "Sealed price dial"); dial.setAttribute("aria-valuemin", "1"); dial.setAttribute("aria-valuemax", "1000");
    dial.innerHTML = `<div class="aperture-core"><small>SEALED PRICE</small><span class="aperture-value">500</span><span class="unit">UNITS · 1–1000</span></div>`;
    const side = document.createElement("div"); side.className = "aperture-side";
    const input = document.createElement("input");
    input.type = "number"; input.min = "1"; input.max = "1000"; input.value = "500";
    input.setAttribute("aria-label", "Sealed price");
    const label = document.createElement("label"); label.textContent = "DRAG THE DIAL OR TYPE";
    label.appendChild(input);
    const preview = document.createElement("div"); preview.className = "cipher-preview";
    const note = document.createElement("p"); note.className = "seal-note";
    note.textContent = "Your price is encrypted in this browser. The chain only ever sees a ciphertext handle — highest unique price wins, copying cancels both.";
    const valueEl = dial.querySelector(".aperture-value") as HTMLElement;
    const sync = (v: string) => {
      const n = Math.max(1, Math.min(1000, Math.round(Number(v) || 1)));
      input.value = String(n); valueEl.textContent = String(n);
      dial.style.setProperty("--fill", String(((n - 1) / 999) * 100));
      dial.setAttribute("aria-valuenow", String(n));
      preview.textContent = `CIPHERTEXT PREVIEW ${scramble(n)}`;
    };
    input.oninput = () => sync(input.value);
    const fromPointer = (e: PointerEvent) => {
      const r = dial.getBoundingClientRect();
      const dx = e.clientX - (r.left + r.width / 2), dy = e.clientY - (r.top + r.height / 2);
      let frac = (Math.atan2(dx, -dy) / (Math.PI * 2) + 1) % 1; // 0 at top, clockwise
      sync(String(1 + frac * 999));
    };
    let dragging = false;
    dial.addEventListener("pointerdown", (e) => { dragging = true; dial.setPointerCapture(e.pointerId); fromPointer(e); });
    dial.addEventListener("pointermove", (e) => { if (dragging) fromPointer(e); });
    dial.addEventListener("pointerup", () => { dragging = false; });
    dial.addEventListener("keydown", (e) => {
      const cur = Number(input.value) || 500;
      if (e.key === "ArrowUp" || e.key === "ArrowRight") { sync(String(cur + (e.shiftKey ? 25 : 1))); e.preventDefault(); }
      if (e.key === "ArrowDown" || e.key === "ArrowLeft") { sync(String(cur - (e.shiftKey ? 25 : 1))); e.preventDefault(); }
    });
    sync("500");
    side.append(label, preview, note);
    row.append(dial, side);
    const btn = document.createElement("button");
    btn.className = "btn btn-yellow big";
    btn.textContent = "Seal my price →";
    btn.onclick = () => { el.classList.add("sealing"); vaultBurst(); setTimeout(() => el.classList.remove("sealing"), 650); placeBid(id, Number(input.value), el); };
    actions.append(row, btn);
  }
  if (!resolved && status === "ended" && !resolutionRequested) {
    const btn = document.createElement("button");
    btn.className = "btn btn-black big";
    btn.textContent = "Resolve on ciphertext →";
    btn.onclick = () => { el.querySelector(".fhe-viz")?.classList.add("on"); resolveSale(id, el); };
    actions.append(btn);
  }
  if (resolutionRequested && !resolved) {
    const btn = document.createElement("button");
    btn.className = "btn btn-yellow big";
    btn.textContent = "Finalize reveal →";
    btn.onclick = () => { el.querySelector(".fhe-viz")?.classList.add("on"); finalizeSale(id, el); };
    actions.append(btn);
  }
  if (resolved && !claimed) {
    const canClaim =
      userAddress &&
      (winner.toLowerCase() === userAddress.toLowerCase() ||
        (winner === ethers.ZeroAddress && creator.toLowerCase() === userAddress.toLowerCase()));
    if (canClaim) {
      const btn = document.createElement("button");
      btn.className = "btn btn-yellow big";
      btn.textContent = winner === ethers.ZeroAddress ? "Reclaim credit →" : "Claim allocation →";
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
    vaultFlare(); setStatus($("appStatus"), "Winner finalized and verified on-chain.", "ok");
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

$("connectBtn").addEventListener("click", () => { closeConnectSheet(); connect(); });
$("demoBtn").addEventListener("click", () => { closeConnectSheet(); connectDemo(); });
$("connectToggle").addEventListener("click", (e) => {
  e.stopPropagation();
  const sheet = $("connectSheet");
  sheet.hidden = !sheet.hidden;
  $("connectToggle").setAttribute("aria-expanded", String(!sheet.hidden));
});
document.addEventListener("click", (e) => {
  if (!(e.target as HTMLElement).closest(".connect-wrap")) closeConnectSheet();
});
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeConnectSheet(); });
const vaultCanvas = document.getElementById("vault3d") as HTMLCanvasElement | null;
if (vaultCanvas) { try { initVaultScene(vaultCanvas); } catch { /* WebGL unavailable: hero copy still stands */ } }
setInterval(() => {
  document.querySelectorAll<HTMLElement>(".countdown[data-deadline]").forEach((el) => {
    const deadline = BigInt(el.dataset.deadline || "0");
    el.textContent = fmtCountdown(deadline);
    const left = Number(deadline) * 1000 - Date.now();
    el.classList.toggle("urgent", left > 0 && left < 60000);
  });
}, 1000);
// Hero CTAs: explicit scroll + highlight so the tap visibly does something
// (plain anchor jump was imperceptible on mobile where #how is already on screen).
document.querySelectorAll<HTMLAnchorElement>('.hero-cta a[href^="#"]').forEach((a) => {
  a.addEventListener("click", (e) => {
    const target = document.querySelector<HTMLElement>(a.getAttribute("href") || "");
    if (!target) return;
    e.preventDefault();
    history.replaceState(null, "", a.getAttribute("href"));
    target.scrollIntoView({ behavior: "smooth", block: "start" });
    target.classList.remove("flash");
    void target.offsetWidth; // restart animation
    target.classList.add("flash");
    window.setTimeout(() => target.classList.remove("flash"), 1800);
  });
});
$("copyDemoBtn").addEventListener("click", async () => { if (userAddress) { await navigator.clipboard.writeText(userAddress); setStatus($("appStatus"), "Demo wallet address copied.", "ok"); } });
$("createBtn").addEventListener("click", createSale);
$("refreshBtn").addEventListener("click", loadSales);
setInterval(loadSales, 20000);
loadSales();

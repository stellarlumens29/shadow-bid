/// <reference types="vite/client" />
import { ethers } from "ethers";
import { createInstance, SepoliaConfig } from "@zama-fhe/relayer-sdk/web";
import { SHADOW_BID_ABI } from "./abi";

const RPC_URL = "https://ethereum-sepolia-rpc.publicnode.com";
const SEPOLIA_CHAIN_ID = 11155111n;
// Set at build time: VITE_CONTRACT_ADDRESS=0x... npm run build
const CONTRACT_ADDRESS =
  (import.meta.env.VITE_CONTRACT_ADDRESS as string | undefined) ||
  "0x0000000000000000000000000000000000000000";

const $ = (id: string) => document.getElementById(id) as HTMLElement;
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

const readProvider = new ethers.JsonRpcProvider(RPC_URL);
const readContract = new ethers.Contract(CONTRACT_ADDRESS, SHADOW_BID_ABI, readProvider);

let signer: ethers.Signer | null = null;
let userAddress = "";
let sdk: Awaited<ReturnType<typeof createInstance>> | null = null;
let roundsCache: number[] = [];

function setStatus(el: HTMLElement, msg: string, kind: "" | "err" | "ok" = "") {
  el.textContent = msg;
  el.className = `status ${kind}`;
}

async function getSdk() {
  if (!sdk) sdk = await createInstance({ ...SepoliaConfig, network: RPC_URL });
  return sdk;
}

async function connect() {
  const eth = (window as unknown as { ethereum?: unknown }).ethereum;
  if (!eth) {
    setStatus($("appStatus"), "No wallet found — install MetaMask or Rabby, then reload.", "err");
    return;
  }
  try {
    const provider = new ethers.BrowserProvider(eth as ethers.Eip1193Provider);
    const network = await provider.getNetwork();
    if (network.chainId !== SEPOLIA_CHAIN_ID) {
      await provider.send("wallet_switchEthereumChain", [{ chainId: "0xaa36a7" }]);
    }
    signer = await provider.getSigner();
    userAddress = await signer.getAddress();
    ($("connectBtn") as HTMLButtonElement).textContent = short(userAddress);
    const badge = $("networkBadge");
    badge.textContent = "Sepolia · connected";
    badge.classList.add("ok");
    setStatus($("appStatus"), `Connected as ${userAddress}`, "ok");
    await loadRounds();
  } catch (e) {
    setStatus($("appStatus"), `Connect failed: ${(e as Error).message}`, "err");
  }
}

function fmtCountdown(deadline: bigint): string {
  const left = Number(deadline) * 1000 - Date.now();
  if (left <= 0) return "ended";
  const m = Math.floor(left / 60000);
  const s = Math.floor((left % 60000) / 1000);
  return `${m}m ${s}s left`;
}

async function loadRounds() {
  const box = $("rounds");
  if (CONTRACT_ADDRESS.startsWith("0x0000")) {
    box.innerHTML = `<p class="muted">Contract address not set yet — this build is waiting for the Sepolia deployment.</p>`;
    ($("contractAddr") as HTMLElement).textContent = "not deployed yet";
    return;
  }
  ($("contractAddr") as HTMLElement).textContent = CONTRACT_ADDRESS;
  try {
    const count = Number(await readContract.roundCount());
    roundsCache = Array.from({ length: count }, (_, i) => i).reverse();
    if (count === 0) {
      box.innerHTML = `<p class="muted">No rounds yet — create the first one above.</p>`;
      return;
    }
    box.innerHTML = "";
    for (const id of roundsCache) {
      const el = await renderRound(id);
      box.appendChild(el);
    }
  } catch (e) {
    setStatus($("appStatus"), `Failed to load rounds: ${(e as Error).message}`, "err");
  }
}

async function renderRound(id: number): Promise<HTMLElement> {
  const r = await readContract.getRound(id);
  const [creator, prize, deadline, bidderCount, resolutionRequested, resolved, winner, winningBid, claimed] = r as unknown as [
    string, bigint, bigint, bigint, boolean, boolean, string, number, boolean,
  ];
  const bidders: string[] = await readContract.getBidders(id);
  const myBid = userAddress
    ? localStorage.getItem(`shadowbid:round:${id}:${userAddress.toLowerCase()}`)
    : null;

  const el = document.createElement("div");
  el.className = "round";
  const status = resolved ? "done" : resolutionRequested ? "ended" : Date.now() < Number(deadline) * 1000 ? "open" : "ended";
  const statusLabel = resolved
    ? claimed ? "resolved · claimed" : "resolved · prize waiting"
    : resolutionRequested
      ? "resolving…"
      : status === "open"
        ? "open for bids"
        : "ended · needs resolve";

  el.innerHTML = `
    <header><h3>Round #${id}</h3><span class="pill ${status}">${statusLabel}</span></header>
    <div class="kv">
      <span>Prize <b>${ethers.formatEther(prize)} ETH</b></span>
      <span>Deadline <b>${new Date(Number(deadline) * 1000).toLocaleString()}</b> · ${fmtCountdown(deadline)}</span>
      <span>Bidders <b>${bidderCount}</b></span>
      <span>Creator <b>${short(creator)}</b></span>
    </div>
    ${
      resolved
        ? winner === ethers.ZeroAddress
          ? `<p>Winner: <b>nobody</b> — the house reserve (or no eligible bid) won. The pot returns to the creator.</p>`
          : `<p>Winner: <span class="winner">${short(winner)}</span> with bid <span class="winner">${winningBid}</span></p>`
        : ""
    }
    <div class="bidders">
      ${bidders
        .map((b, i) => {
          const who = b === ethers.ZeroAddress ? "house reserve" : short(b);
          const you = b.toLowerCase() === userAddress.toLowerCase() ? " (you)" : "";
          const val =
            resolved && winner.toLowerCase() === b.toLowerCase() && b !== ethers.ZeroAddress
              ? `bid ${winningBid}`
              : "bid sealed";
          const mine = myBid && b.toLowerCase() === userAddress.toLowerCase() ? ` · your sealed bid: ${myBid} (only you see this)` : "";
          return `<div>#${i} ${who}${you} — ${val}${mine}</div>`;
        })
        .join("") || "<div>No bids yet.</div>"}
    </div>
    <div class="actions"></div>`;

  const actions = el.querySelector(".actions") as HTMLElement;

  if (!resolved && status === "open") {
    const input = document.createElement("input");
    input.type = "number";
    input.min = "1";
    input.max = "1000";
    input.placeholder = "your bid 1–1000";
    const btn = document.createElement("button");
    btn.className = "btn primary small";
    btn.textContent = "Seal bid";
    btn.onclick = () => placeBid(id, Number(input.value), el);
    actions.append(input, btn);
  }
  if (!resolved && status === "ended" && !resolutionRequested) {
    const btn = document.createElement("button");
    btn.className = "btn small";
    btn.textContent = "Resolve round";
    btn.onclick = () => resolveRound(id, el);
    actions.append(btn);
  }
  if (resolutionRequested && !resolved) {
    const btn = document.createElement("button");
    btn.className = "btn primary small";
    btn.textContent = "Finalize (public decrypt)";
    btn.onclick = () => finalizeRound(id, el);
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
      btn.textContent = winner === ethers.ZeroAddress ? "Reclaim pot" : "Claim prize";
      btn.onclick = () => claimPrize(id, el);
      actions.append(btn);
    } else {
      const note = document.createElement("span");
      note.className = "muted";
      note.textContent = "Prize is waiting for the winner to claim.";
      actions.append(note);
    }
  }
  return el;
}

async function needSigner(el: HTMLElement): Promise<ethers.Signer | null> {
  if (!signer) {
    setStatus($("appStatus"), "Connect your wallet first.", "err");
    await connect();
  }
  if (!signer) return null;
  void el;
  return signer;
}

async function placeBid(roundId: number, value: number, el: HTMLElement) {
  const s = await needSigner(el);
  if (!s) return;
  if (!Number.isInteger(value) || value < 1 || value > 1000) {
    setStatus($("appStatus"), "Bid must be a whole number from 1 to 1000.", "err");
    return;
  }
  try {
    setStatus($("appStatus"), "Encrypting your bid in the browser…");
    const inst = await getSdk();
    const input = inst.createEncryptedInput(CONTRACT_ADDRESS, userAddress);
    input.add32(value);
    const enc = await input.encrypt();
    const c = new ethers.Contract(CONTRACT_ADDRESS, SHADOW_BID_ABI, s);
    setStatus($("appStatus"), "Sending sealed bid… (the chain only ever sees a ciphertext)");
    const tx = await c.placeBid(roundId, enc.handles[0], enc.inputProof);
    await tx.wait();
    localStorage.setItem(`shadowbid:round:${roundId}:${userAddress.toLowerCase()}`, String(value));
    setStatus($("appStatus"), `Bid sealed. Nobody can see it — not even the contract.`, "ok");
    await loadRounds();
  } catch (e) {
    setStatus($("appStatus"), `Bid failed: ${(e as Error).message}`, "err");
  }
}

async function resolveRound(roundId: number, el: HTMLElement) {
  const s = await needSigner(el);
  if (!s) return;
  try {
    setStatus($("appStatus"), "Resolving — the contract finds the highest unique bid homomorphically…");
    const c = new ethers.Contract(CONTRACT_ADDRESS, SHADOW_BID_ABI, s);
    const tx = await c.resolve(roundId);
    await tx.wait();
    setStatus($("appStatus"), "Resolved on-chain. Now finalize to publicly decrypt the winner.", "ok");
    await loadRounds();
  } catch (e) {
    setStatus($("appStatus"), `Resolve failed: ${(e as Error).message}`, "err");
  }
}

async function finalizeRound(roundId: number, el: HTMLElement) {
  const s = await needSigner(el);
  if (!s) return;
  try {
    setStatus($("appStatus"), "Asking the relayer to publicly decrypt the winner (KMS proof)…");
    const inst = await getSdk();
    const cRead = new ethers.Contract(CONTRACT_ADDRESS, SHADOW_BID_ABI, readProvider);
    const [bidHandle, indexHandle] = await cRead.getResultHandles(roundId);
    const decrypted = await inst.publicDecrypt([bidHandle, indexHandle]);
    const c = new ethers.Contract(CONTRACT_ADDRESS, SHADOW_BID_ABI, s);
    const tx = await c.finalizeResolution(roundId, decrypted.abiEncodedClearValues, decrypted.decryptionProof);
    await tx.wait();
    setStatus($("appStatus"), "Winner finalized and verified on-chain.", "ok");
    await loadRounds();
  } catch (e) {
    setStatus($("appStatus"), `Finalize failed: ${(e as Error).message}`, "err");
  }
}

async function claimPrize(roundId: number, el: HTMLElement) {
  const s = await needSigner(el);
  if (!s) return;
  try {
    const c = new ethers.Contract(CONTRACT_ADDRESS, SHADOW_BID_ABI, s);
    const tx = await c.claimPrize(roundId);
    await tx.wait();
    setStatus($("appStatus"), "Prize claimed.", "ok");
    await loadRounds();
  } catch (e) {
    setStatus($("appStatus"), `Claim failed: ${(e as Error).message}`, "err");
  }
}

async function createRound() {
  const s = await needSigner($("createCard"));
  if (!s) return;
  const prizeEth = ($("prizeInput") as HTMLInputElement).value;
  const durationMin = Number(($("durationInput") as HTMLInputElement).value);
  const reserveRaw = ($("reserveInput") as HTMLInputElement).value;
  const statusEl = $("createStatus");
  try {
    if (!prizeEth || Number(prizeEth) <= 0) throw new Error("Prize must be more than 0 ETH.");
    if (!Number.isInteger(durationMin) || durationMin < 1) throw new Error("Duration must be at least 1 minute.");
    const hasReserve = reserveRaw !== "";
    let reserveHandle = ethers.ZeroHash;
    let reserveProof = "0x";
    if (hasReserve) {
      const rv = Number(reserveRaw);
      if (!Number.isInteger(rv) || rv < 1 || rv > 1000) throw new Error("Reserve must be 1–1000.");
      setStatus(statusEl, "Encrypting the house reserve…");
      const inst = await getSdk();
      const input = inst.createEncryptedInput(CONTRACT_ADDRESS, userAddress);
      input.add32(rv);
      const enc = await input.encrypt();
      reserveHandle = ethers.hexlify(enc.handles[0]);
      reserveProof = ethers.hexlify(enc.inputProof);
    }
    const c = new ethers.Contract(CONTRACT_ADDRESS, SHADOW_BID_ABI, s);
    setStatus(statusEl, "Creating round…");
    const tx = await c.createRound(durationMin * 60, hasReserve, reserveHandle, reserveProof, {
      value: ethers.parseEther(prizeEth),
    });
    await tx.wait();
    setStatus(statusEl, "Round created.", "ok");
    await loadRounds();
  } catch (e) {
    setStatus(statusEl, `Create failed: ${(e as Error).message}`, "err");
  }
}

$("connectBtn").addEventListener("click", connect);
$("createBtn").addEventListener("click", createRound);
$("refreshBtn").addEventListener("click", loadRounds);
setInterval(loadRounds, 20000);
loadRounds();

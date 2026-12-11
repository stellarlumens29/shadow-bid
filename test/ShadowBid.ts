import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import { ethers, fhevm } from "hardhat";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import { ShadowBid, ShadowBid__factory } from "../types";
import { expect } from "chai";
import { FhevmType } from "@fhevm/hardhat-plugin";

const PRIZE = ethers.parseEther("0.01");
const NO_WINNER = 2n ** 32n - 1n;

type Signers = {
  deployer: HardhatEthersSigner;
  creator: HardhatEthersSigner;
  alice: HardhatEthersSigner;
  bob: HardhatEthersSigner;
  carol: HardhatEthersSigner;
  dave: HardhatEthersSigner;
};

async function deployFixture() {
  const factory = (await ethers.getContractFactory("ShadowBid")) as ShadowBid__factory;
  const contract = (await factory.deploy()) as ShadowBid;
  const address = await contract.getAddress();
  return { contract, address };
}

/** Encrypt a uint32 for `signer` against `contractAddress` (mock fhevm). */
async function encInput(contractAddress: string, signer: HardhatEthersSigner, value: number) {
  return fhevm.createEncryptedInput(contractAddress, signer.address).add32(value).encrypt();
}

/** Run the full self-relaying finalize flow in the mock environment.
 *  Uses the mock relayer's v1 public-decrypt provider method directly, because
 *  fhevm.debugger.createDecryptionSignatures is not wired in hardhat-plugin 0.4.2
 *  (the provider has no fhevm_createDecryptionSignatures case). The handler returns
 *  { decrypted_value (abi-encoded cleartexts), signatures }; the proof is packed as
 *  numSigners(1B) + signatures(65B each) + extraData(0x00), matching FHE.sol. */
async function finalize(
  contract: ShadowBid,
  roundId: number,
): Promise<{ winningBid: bigint; winnerIndex: bigint }> {
  const [bidHandle, indexHandle] = await contract.getResultHandles(roundId);
  const res = await ethers.provider.send("fhevm_relayer_v1_public_decrypt", [
    { ciphertextHandles: [bidHandle, indexHandle], extraData: "0x00" },
  ]);
  const abiEncoded: string = res.decrypted_value;
  const sigs: string[] = res.signatures;
  const proof = ethers.concat([
    ethers.solidityPacked(["uint8"], [sigs.length]),
    ...sigs,
    "0x00",
  ]);
  await (await contract.finalizeResolution(roundId, abiEncoded, proof)).wait();
  const [winningBid, winnerIndex] = ethers.AbiCoder.defaultAbiCoder().decode(
    ["uint32", "uint32"],
    abiEncoded,
  ) as unknown as [bigint, bigint];
  return { winningBid, winnerIndex };
}

describe("ShadowBid", function () {
  let signers: Signers;
  let contract: ShadowBid;
  let address: string;

  before(async function () {
    const ethSigners: HardhatEthersSigner[] = await ethers.getSigners();
    signers = {
      deployer: ethSigners[0],
      creator: ethSigners[1],
      alice: ethSigners[2],
      bob: ethSigners[3],
      carol: ethSigners[4],
      dave: ethSigners[5],
    };
  });

  beforeEach(async function () {
    if (!fhevm.isMock) {
      console.warn(`This suite runs on the FHEVM mock only`);
      this.skip();
    }
    ({ contract, address } = await deployFixture());
  });

  async function createRound(
    creator: HardhatEthersSigner,
    opts: { duration?: number; reserve?: number; prize?: bigint } = {},
  ) {
    const duration = opts.duration ?? 3600;
    const prize = opts.prize ?? PRIZE;
    const hasReserve = opts.reserve !== undefined;
    let reserveHandle = ethers.ZeroHash;
    let reserveProof = "0x";
    if (hasReserve) {
      const enc = await encInput(address, creator, opts.reserve!);
      reserveHandle = ethers.hexlify(enc.handles[0]);
      reserveProof = enc.inputProof;
    }
    const tx = await contract
      .connect(creator)
      .createRound(duration, hasReserve, reserveHandle, reserveProof, { value: prize });
    const receipt = await tx.wait();
    const roundId = 0; // first round in each fresh fixture
    expect(receipt).to.not.eq(null);
    return roundId;
  }

  async function placeBid(roundId: number, bidder: HardhatEthersSigner, value: number) {
    const enc = await encInput(address, bidder, value);
    const tx = await contract.connect(bidder).placeBid(roundId, enc.handles[0], enc.inputProof);
    await tx.wait();
  }

  it("highest UNIQUE bid wins; duplicate top bids cancel each other", async function () {
    // reserve 500, alice 700, bob 500 (ties reserve), carol 900 -> carol wins with 900
    const roundId = await createRound(signers.creator, { reserve: 500 });
    await placeBid(roundId, signers.alice, 700);
    await placeBid(roundId, signers.bob, 500);
    await placeBid(roundId, signers.carol, 900);

    await time.increase(3601);
    const resolveTx = await (await contract.resolve(roundId)).wait();
    console.log(`      resolve gas used: ${resolveTx?.gasUsed}`);

    const { winningBid, winnerIndex } = await finalize(contract, roundId);
    expect(winningBid).to.eq(900);
    // bidders: [HOUSE(0), alice(1), bob(2), carol(3)]
    expect(winnerIndex).to.eq(3);

    const r = await contract.getRound(roundId);
    expect(r.resolved).to.eq(true);
    expect(r.winner).to.eq(signers.carol.address);
    expect(r.winningBid).to.eq(900);

    const before = await ethers.provider.getBalance(signers.carol.address);
    const claimTx = await contract.connect(signers.carol).claimPrize(roundId);
    const claimReceipt = await claimTx.wait();
    const gasCost = claimReceipt!.gasUsed * (claimTx.gasPrice ?? 0n);
    const after = await ethers.provider.getBalance(signers.carol.address);
    expect(after - before + gasCost).to.eq(PRIZE);
  });

  it("tied top bids lose to a lower unique bid", async function () {
    const roundId = await createRound(signers.creator, { reserve: 100 });
    await placeBid(roundId, signers.alice, 800);
    await placeBid(roundId, signers.bob, 800);
    await placeBid(roundId, signers.carol, 700);
    await time.increase(3601);
    await (await contract.resolve(roundId)).wait();
    const { winningBid, winnerIndex } = await finalize(contract, roundId);
    expect(winningBid).to.eq(700);
    expect(winnerIndex).to.eq(3); // carol
    const r = await contract.getRound(roundId);
    expect(r.winner).to.eq(signers.carol.address);
  });

  it("reserve wins when nobody beats it; creator reclaims the pot", async function () {
    const roundId = await createRound(signers.creator, { reserve: 500 });
    await placeBid(roundId, signers.alice, 400);
    await time.increase(3601);
    await (await contract.resolve(roundId)).wait();
    const { winningBid, winnerIndex } = await finalize(contract, roundId);
    expect(winningBid).to.eq(500);
    expect(winnerIndex).to.eq(0); // HOUSE index
    const r = await contract.getRound(roundId);
    expect(r.winner).to.eq(ethers.ZeroAddress);

    // winner (nobody) -> creator claims
    await expect(contract.connect(signers.alice).claimPrize(roundId)).to.be.revertedWithCustomError(
      contract,
      "NotWinner",
    );
    const before = await ethers.provider.getBalance(signers.creator.address);
    const tx = await contract.connect(signers.creator).claimPrize(roundId);
    const receipt = await tx.wait();
    const gasCost = receipt!.gasUsed * (tx.gasPrice ?? 0n);
    const after = await ethers.provider.getBalance(signers.creator.address);
    expect(after - before + gasCost).to.eq(PRIZE);
  });

  it("no bids at all: no winner, creator reclaims", async function () {
    const roundId = await createRound(signers.creator, {});
    await time.increase(3601);
    await (await contract.resolve(roundId)).wait();
    const { winningBid, winnerIndex } = await finalize(contract, roundId);
    expect(winningBid).to.eq(0);
    expect(winnerIndex).to.eq(NO_WINNER);
    const r = await contract.getRound(roundId);
    expect(r.winner).to.eq(ethers.ZeroAddress);
    await (await contract.connect(signers.creator).claimPrize(roundId)).wait();
    expect((await contract.getRound(roundId)).claimed).to.eq(true);
  });

  it("out-of-range bid is clamped to 0 and cannot win", async function () {
    const roundId = await createRound(signers.creator, { reserve: 500 });
    await placeBid(roundId, signers.alice, 5000); // > MAX_BID 1000 -> clamped to 0
    await time.increase(3601);
    await (await contract.resolve(roundId)).wait();
    const { winningBid } = await finalize(contract, roundId);
    expect(winningBid).to.eq(500); // reserve wins
  });

  it("one bid per address; second bid reverts", async function () {
    const roundId = await createRound(signers.creator, {});
    await placeBid(roundId, signers.alice, 100);
    const enc = await encInput(address, signers.alice, 200);
    await expect(
      contract.connect(signers.alice).placeBid(roundId, enc.handles[0], enc.inputProof),
    ).to.be.revertedWithCustomError(contract, "AlreadyBid");
  });

  it("bids cannot be read before resolve; losers stay sealed after", async function () {
    const roundId = await createRound(signers.creator, { reserve: 500 });
    await placeBid(roundId, signers.alice, 700);
    await placeBid(roundId, signers.bob, 300);

    // Alice cannot decrypt Bob's bid (no ACL for her)
    const bobHandle = await contract.getBidHandle(roundId, 2);
    await expect(
      fhevm.userDecryptEuint(FhevmType.euint32, bobHandle, address, signers.alice),
    ).to.be.rejected;

    // Nobody can publicly decrypt a bid handle before it is marked decryptable
    await expect(fhevm.publicDecryptEuint(FhevmType.euint32, bobHandle)).to.be.rejected;

    // Bob CAN decrypt his own bid
    const bobClear = await fhevm.userDecryptEuint(FhevmType.euint32, bobHandle, address, signers.bob);
    expect(bobClear).to.eq(300);

    await time.increase(3601);
    await (await contract.resolve(roundId)).wait();
    await finalize(contract, roundId);

    // After resolve, losers' bid handles are STILL not publicly decryptable
    await expect(fhevm.publicDecryptEuint(FhevmType.euint32, bobHandle)).to.be.rejected;
    // ...but the winner's own bid remains user-decryptable by the winner
    const aliceHandle = await contract.getBidHandle(roundId, 1);
    const aliceClear = await fhevm.userDecryptEuint(
      FhevmType.euint32,
      aliceHandle,
      address,
      signers.alice,
    );
    expect(aliceClear).to.eq(700);
  });

  it("resolve before deadline reverts; finalize twice reverts; forged cleartext reverts", async function () {
    const roundId = await createRound(signers.creator, {});
    await placeBid(roundId, signers.alice, 100);
    await expect(contract.resolve(roundId)).to.be.revertedWithCustomError(contract, "RoundNotEnded");
    await time.increase(3601);
    await (await contract.resolve(roundId)).wait();
    await expect(contract.resolve(roundId)).to.be.revertedWithCustomError(
      contract,
      "AlreadyRequested",
    );

    // forged cleartext: wrong winning bid. The KMS signatures bind the TRUE cleartexts,
    // so the digest no longer matches and the KMSVerifier reverts KMSInvalidSigner
    // (0x6475522d) before checkSignatures can throw InvalidKMSSignatures. Either way
    // the forged result is rejected and the round stays unresolved.
    const [bidHandle, indexHandle] = await contract.getResultHandles(roundId);
    const forged = ethers.AbiCoder.defaultAbiCoder().encode(["uint32", "uint32"], [999, 1]);
    const res = await ethers.provider.send("fhevm_relayer_v1_public_decrypt", [
      { ciphertextHandles: [bidHandle, indexHandle], extraData: "0x00" },
    ]);
    const sigs: string[] = res.signatures;
    const proof = ethers.concat([
      ethers.solidityPacked(["uint8"], [sigs.length]),
      ...sigs,
      "0x00",
    ]);
    const kmsInvalidSignerSelector = ethers.id("KMSInvalidSigner(address)").slice(0, 10);
    let revertedWithKmsError = false;
    try {
      await (await contract.finalizeResolution(roundId, forged, proof)).wait();
    } catch (e: unknown) {
      const data = (e as { data?: string }).data ?? "";
      revertedWithKmsError = data.startsWith(kmsInvalidSignerSelector);
    }
    expect(revertedWithKmsError).to.eq(true);
    expect((await contract.getRound(roundId)).resolved).to.eq(false);

    // proper finalize works, second finalize reverts
    await finalize(contract, roundId);
    const abiEncoded: string = res.decrypted_value;
    await expect(contract.finalizeResolution(roundId, abiEncoded, proof)).to.be.revertedWithCustomError(
      contract,
      "AlreadyResolved",
    );
  });
});

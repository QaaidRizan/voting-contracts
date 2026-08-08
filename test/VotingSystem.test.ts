import { expect } from "chai";
import { ethers } from "hardhat";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import { VotingSystem } from "../typechain-types";
import { SignerWithAddress } from "@nomicfoundation/hardhat-ethers/signers";

/**
 * VotingSystem Contract Tests
 * Covers: Election lifecycle, Candidate management,
 *         Voter whitelisting, Vote casting, Access control.
 */
describe("VotingSystem", function () {
  let votingSystem: VotingSystem;
  let owner: SignerWithAddress;
  let admin2: SignerWithAddress;
  let voter1: SignerWithAddress;
  let voter2: SignerWithAddress;
  let voter3: SignerWithAddress;

  // Helpers — always derive times from the chain clock (not Date.now at load)
  const ONE_HOUR = 3600;
  const ONE_DAY = 86400;

  async function electionWindow() {
    const latest = await time.latest();
    // start == latest so OPEN elections are immediately votable in unit tests
    return { start: latest, end: latest + ONE_DAY };
  }

  async function futureElectionWindow() {
    const latest = await time.latest();
    return { start: latest + ONE_HOUR, end: latest + ONE_DAY };
  }

  beforeEach(async function () {
    [owner, admin2, voter1, voter2, voter3] = await ethers.getSigners();
    const VotingSystemFactory = await ethers.getContractFactory("VotingSystem");
    votingSystem = (await VotingSystemFactory.deploy()) as VotingSystem;
    await votingSystem.waitForDeployment();
  });

  // ─── Deployment ─────────────────────────────────────────────────────────────

  describe("Deployment", function () {
    it("Should set the deployer as the owner", async function () {
      expect(await votingSystem.owner()).to.equal(owner.address);
    });

    it("Should start with zero elections and candidates", async function () {
      expect(await votingSystem.electionCount()).to.equal(0);
      expect(await votingSystem.candidateCount()).to.equal(0);
    });
  });

  // ─── Election Creation ───────────────────────────────────────────────────────

  describe("createElection", function () {
    it("Should create an election and emit ElectionCreated", async function () {
      const { start, end } = await electionWindow();

      const tx = await votingSystem.createElection(start, end);
      await expect(tx)
        .to.emit(votingSystem, "ElectionCreated")
        .withArgs(1, start, end);

      const election = await votingSystem.elections(1);
      expect(election.id).to.equal(1);
      expect(election.status).to.equal(0); // DRAFT
      expect(election.startTime).to.equal(start);
      expect(election.endTime).to.equal(end);
      expect(election.exists).to.equal(true);

      expect(await votingSystem.electionCount()).to.equal(1);
    });

    it("Should auto-increment election IDs", async function () {
      const { start, end } = await electionWindow();
      await votingSystem.createElection(start, end);
      await votingSystem.createElection(start, end);

      expect(await votingSystem.electionCount()).to.equal(2);
      const e2 = await votingSystem.elections(2);
      expect(e2.id).to.equal(2);
    });

    it("Should revert if startTime >= endTime", async function () {
      const latest = await time.latest();
      await expect(
        votingSystem.createElection(latest + ONE_DAY, latest + ONE_HOUR)
      ).to.be.revertedWithCustomError(votingSystem, "InvalidTimeRange");
    });

    it("Should revert if called by non-owner", async function () {
      const { start, end } = await electionWindow();
      await expect(
        votingSystem.connect(voter1).createElection(start, end)
      ).to.be.revertedWithCustomError(votingSystem, "OnlyOwner");
    });
  });

  // ─── Election Lifecycle ─────────────────────────────────────────────────────

  describe("Election Lifecycle (DRAFT → OPEN → CLOSED)", function () {
    let electionId: number;

    beforeEach(async function () {
      const { start, end } = await electionWindow();
      const tx = await votingSystem.createElection(start, end);
      await tx.wait();
      electionId = 1;
    });

    it("Should open a DRAFT election and emit ElectionOpened", async function () {
      await expect(votingSystem.openElection(electionId))
        .to.emit(votingSystem, "ElectionOpened")
        .withArgs(electionId);

      expect(await votingSystem.getElectionStatus(electionId)).to.equal(1); // OPEN
    });

    it("Should close an OPEN election and emit ElectionClosed", async function () {
      await votingSystem.openElection(electionId);
      await expect(votingSystem.closeElection(electionId))
        .to.emit(votingSystem, "ElectionClosed")
        .withArgs(electionId);

      expect(await votingSystem.getElectionStatus(electionId)).to.equal(2); // CLOSED
    });

    it("Should revert when opening an already OPEN election", async function () {
      await votingSystem.openElection(electionId);
      await expect(
        votingSystem.openElection(electionId)
      ).to.be.revertedWithCustomError(votingSystem, "InvalidStatusTransition");
    });

    it("Should revert when closing a DRAFT election directly", async function () {
      await expect(
        votingSystem.closeElection(electionId)
      ).to.be.revertedWithCustomError(votingSystem, "InvalidStatusTransition");
    });

    it("Should revert for a non-existent election", async function () {
      await expect(
        votingSystem.openElection(999)
      ).to.be.revertedWithCustomError(votingSystem, "ElectionNotFound");
    });
  });

  // ─── Candidate Management ────────────────────────────────────────────────────

  describe("Candidate Management", function () {
    let electionId: number;

    beforeEach(async function () {
      const { start, end } = await electionWindow();
      await votingSystem.createElection(start, end);
      electionId = 1;
    });

    it("Should add a candidate to a DRAFT election and emit CandidateAdded", async function () {
      await expect(votingSystem.addCandidate(electionId))
        .to.emit(votingSystem, "CandidateAdded")
        .withArgs(electionId, 1);

      const candidate = await votingSystem.candidates(1);
      expect(candidate.id).to.equal(1);
      expect(candidate.electionId).to.equal(electionId);
      expect(candidate.voteCount).to.equal(0);
      expect(candidate.exists).to.equal(true);
    });

    it("Should add multiple candidates with auto-incrementing IDs", async function () {
      await votingSystem.addCandidate(electionId);
      await votingSystem.addCandidate(electionId);

      expect(await votingSystem.candidateCount()).to.equal(2);
      const ids = await votingSystem.getCandidateIds(electionId);
      expect(ids.length).to.equal(2);
    });

    it("Should remove a candidate from a DRAFT election and emit CandidateRemoved", async function () {
      await votingSystem.addCandidate(electionId);
      await expect(votingSystem.removeCandidate(electionId, 1))
        .to.emit(votingSystem, "CandidateRemoved")
        .withArgs(electionId, 1);

      const ids = await votingSystem.getCandidateIds(electionId);
      expect(ids.length).to.equal(0);
    });

    it("Should revert adding a candidate to an OPEN election", async function () {
      await votingSystem.openElection(electionId);
      await expect(
        votingSystem.addCandidate(electionId)
      ).to.be.revertedWithCustomError(votingSystem, "ElectionMustBeDraft");
    });

    it("Should revert removing a candidate from an OPEN election", async function () {
      await votingSystem.addCandidate(electionId);
      await votingSystem.openElection(electionId);
      await expect(
        votingSystem.removeCandidate(electionId, 1)
      ).to.be.revertedWithCustomError(votingSystem, "ElectionMustBeDraft");
    });

    it("Should revert adding a candidate by non-owner", async function () {
      await expect(
        votingSystem.connect(voter1).addCandidate(electionId)
      ).to.be.revertedWithCustomError(votingSystem, "OnlyOwner");
    });
  });

  // ─── Voter Whitelisting ─────────────────────────────────────────────────────

  describe("Voter Whitelisting", function () {
    let electionId: number;

    beforeEach(async function () {
      const { start, end } = await electionWindow();
      await votingSystem.createElection(start, end);
      electionId = 1;
    });

    it("Should whitelist a voter and emit VoterWhitelisted", async function () {
      await expect(votingSystem.whitelistVoter(electionId, voter1.address))
        .to.emit(votingSystem, "VoterWhitelisted")
        .withArgs(electionId, voter1.address);

      expect(await votingSystem.isWhitelisted(electionId, voter1.address)).to.equal(true);
    });

    it("Should batch-whitelist multiple voters", async function () {
      await votingSystem.whitelistVotersBatch(
        electionId,
        [voter1.address, voter2.address, voter3.address]
      );

      expect(await votingSystem.checkIsWhitelisted(electionId, voter1.address)).to.equal(true);
      expect(await votingSystem.checkIsWhitelisted(electionId, voter2.address)).to.equal(true);
      expect(await votingSystem.checkIsWhitelisted(electionId, voter3.address)).to.equal(true);
    });

    it("Should remove a voter from the whitelist", async function () {
      await votingSystem.whitelistVoter(electionId, voter1.address);
      await expect(votingSystem.removeVoterFromWhitelist(electionId, voter1.address))
        .to.emit(votingSystem, "VoterRemovedFromWhitelist")
        .withArgs(electionId, voter1.address);

      expect(await votingSystem.checkIsWhitelisted(electionId, voter1.address)).to.equal(false);
    });

    it("Should revert whitelisting by non-owner", async function () {
      await expect(
        votingSystem.connect(voter1).whitelistVoter(electionId, voter2.address)
      ).to.be.revertedWithCustomError(votingSystem, "OnlyOwner");
    });
  });

  // ─── Vote Casting ────────────────────────────────────────────────────────────

  describe("castVote", function () {
    let electionId: number;
    let candidateId: number;

    beforeEach(async function () {
      // Setup: create election, add candidate, whitelist voter, open election
      const { start, end } = await electionWindow();
      await votingSystem.createElection(start, end);
      electionId = 1;
      await votingSystem.addCandidate(electionId);
      candidateId = 1;
      await votingSystem.whitelistVoter(electionId, voter1.address);
      await votingSystem.whitelistVoter(electionId, voter2.address);
      await votingSystem.openElection(electionId);
    });

    it("Should cast a vote successfully and emit VoteCasted", async function () {
      await expect(
        votingSystem.connect(voter1).castVote(electionId, candidateId)
      )
        .to.emit(votingSystem, "VoteCasted")
        .withArgs(electionId, candidateId, voter1.address);

      expect(await votingSystem.getVoteCount(candidateId)).to.equal(1);
      expect(await votingSystem.checkHasVoted(electionId, voter1.address)).to.equal(true);
      expect(await votingSystem.getVoteChoice(electionId, voter1.address)).to.equal(candidateId);
    });

    it("Should allow multiple different voters to vote", async function () {
      await votingSystem.connect(voter1).castVote(electionId, candidateId);
      await votingSystem.connect(voter2).castVote(electionId, candidateId);

      expect(await votingSystem.getVoteCount(candidateId)).to.equal(2);
    });

    it("Should revert if voter selects the same candidate again", async function () {
      await votingSystem.connect(voter1).castVote(electionId, candidateId);
      await expect(
        votingSystem.connect(voter1).castVote(electionId, candidateId)
      ).to.be.revertedWithCustomError(votingSystem, "SameCandidateSelected");
    });

    it("Should allow changing vote to another candidate and update tallies", async function () {
      // Fresh DRAFT election with two candidates, then open
      const { start, end } = await electionWindow();
      await votingSystem.createElection(start, end);
      const eid = 2;
      await votingSystem.addCandidate(eid); // candidate 2
      await votingSystem.addCandidate(eid); // candidate 3
      await votingSystem.whitelistVoter(eid, voter1.address);
      await votingSystem.openElection(eid);

      await votingSystem.connect(voter1).castVote(eid, 2);
      expect(await votingSystem.getVoteCount(2)).to.equal(1);
      expect(await votingSystem.getVoteCount(3)).to.equal(0);

      await expect(
        votingSystem.connect(voter1).castVote(eid, 3)
      )
        .to.emit(votingSystem, "VoteUpdated")
        .withArgs(eid, 2, 3, voter1.address);

      expect(await votingSystem.getVoteCount(2)).to.equal(0);
      expect(await votingSystem.getVoteCount(3)).to.equal(1);
      expect(await votingSystem.getVoteChoice(eid, voter1.address)).to.equal(3);
      expect(await votingSystem.checkHasVoted(eid, voter1.address)).to.equal(true);
    });

    it("Should reject vote changes after the election deadline", async function () {
      const { start, end } = await electionWindow();
      await votingSystem.createElection(start, end);
      const eid = 2;
      await votingSystem.addCandidate(eid); // candidate 2
      await votingSystem.addCandidate(eid); // candidate 3
      await votingSystem.whitelistVoter(eid, voter1.address);
      await votingSystem.openElection(eid);

      await votingSystem.connect(voter1).castVote(eid, 2);
      await time.increase(ONE_DAY + ONE_HOUR);

      await expect(
        votingSystem.connect(voter1).castVote(eid, 3)
      ).to.be.revertedWithCustomError(votingSystem, "BeyondElectionEndTime");

      // Tallies remain locked on the original choice
      expect(await votingSystem.getVoteCount(2)).to.equal(1);
      expect(await votingSystem.getVoteChoice(eid, voter1.address)).to.equal(2);
    });

    it("Should revert if voting before startTime", async function () {
      const { start, end } = await futureElectionWindow();
      await votingSystem.createElection(start, end);
      const eid = 2;
      await votingSystem.addCandidate(eid);
      await votingSystem.whitelistVoter(eid, voter1.address);
      await votingSystem.openElection(eid);

      await expect(
        votingSystem.connect(voter1).castVote(eid, 2)
      ).to.be.revertedWithCustomError(votingSystem, "BeforeElectionStartTime");
    });

    it("Should revert if voter is not whitelisted", async function () {
      await expect(
        votingSystem.connect(voter3).castVote(electionId, candidateId)
      ).to.be.revertedWithCustomError(votingSystem, "NotWhitelisted");
    });

    it("Should revert if election is not OPEN (DRAFT)", async function () {
      const { start, end } = await electionWindow();
      await votingSystem.createElection(start, end);
      await votingSystem.addCandidate(2);
      await expect(
        votingSystem.connect(voter1).castVote(2, 2)
      ).to.be.revertedWithCustomError(votingSystem, "ElectionMustBeOpen");
    });

    it("Should revert if election is CLOSED", async function () {
      await votingSystem.closeElection(electionId);
      await expect(
        votingSystem.connect(voter1).castVote(electionId, candidateId)
      ).to.be.revertedWithCustomError(votingSystem, "ElectionMustBeOpen");
    });

    it("Should revert if voting past the election end time", async function () {
      // Fast-forward time past the election endTime
      await time.increase(ONE_DAY + ONE_HOUR);

      await expect(
        votingSystem.connect(voter1).castVote(electionId, candidateId)
      ).to.be.revertedWithCustomError(votingSystem, "BeyondElectionEndTime");
    });

    it("Should revert if candidateId does not belong to this election", async function () {
      // Create a second election and add a candidate to it
      const { start, end } = await electionWindow();
      await votingSystem.createElection(start, end);
      await votingSystem.addCandidate(2); // candidateId = 2, electionId = 2

      await expect(
        votingSystem.connect(voter1).castVote(electionId, 2) // wrong candidate for electionId 1
      ).to.be.revertedWithCustomError(votingSystem, "CandidateNotInElection");
    });
  });

  // ─── View Functions ──────────────────────────────────────────────────────────

  describe("getElectionResults", function () {
    it("Should return correct vote counts for all candidates", async function () {
      const { start, end } = await electionWindow();
      await votingSystem.createElection(start, end);
      await votingSystem.addCandidate(1); // candidateId = 1
      await votingSystem.addCandidate(1); // candidateId = 2
      await votingSystem.whitelistVoter(1, voter1.address);
      await votingSystem.whitelistVoter(1, voter2.address);
      await votingSystem.whitelistVoter(1, voter3.address);
      await votingSystem.openElection(1);

      await votingSystem.connect(voter1).castVote(1, 1);
      await votingSystem.connect(voter2).castVote(1, 1);
      await votingSystem.connect(voter3).castVote(1, 2);

      const [candidateIds, voteCounts] = await votingSystem.getElectionResults(1);
      expect(voteCounts[0]).to.equal(2); // candidate 1 got 2 votes
      expect(voteCounts[1]).to.equal(1); // candidate 2 got 1 vote
    });

    it("Should report transparency flags for live vs final results", async function () {
      const { start, end } = await electionWindow();
      await votingSystem.createElection(start, end);
      await votingSystem.addCandidate(1);
      await votingSystem.openElection(1);

      let info = await votingSystem.getElectionTransparency(1);
      expect(info.votingOpen).to.equal(true);
      expect(info.resultsFinal).to.equal(false);

      await time.increase(ONE_DAY + 10);
      info = await votingSystem.getElectionTransparency(1);
      expect(info.votingOpen).to.equal(false);
      expect(info.resultsFinal).to.equal(true);
    });
  });

  describe("finalizeElection", function () {
    it("Should let anyone close an election after endTime", async function () {
      const { start, end } = await electionWindow();
      await votingSystem.createElection(start, end);
      await votingSystem.openElection(1);
      await time.increase(ONE_DAY + 10);

      await expect(votingSystem.connect(voter1).finalizeElection(1))
        .to.emit(votingSystem, "ElectionClosed")
        .withArgs(1);

      expect(await votingSystem.getElectionStatus(1)).to.equal(2); // CLOSED
    });

    it("Should revert finalize before endTime", async function () {
      const { start, end } = await electionWindow();
      await votingSystem.createElection(start, end);
      await votingSystem.openElection(1);

      await expect(
        votingSystem.connect(voter1).finalizeElection(1)
      ).to.be.revertedWithCustomError(votingSystem, "VotingPeriodNotEnded");
    });
  });

  // ─── Ownership Transfer ─────────────────────────────────────────────────────

  describe("transferOwnership", function () {
    it("Should transfer ownership to a new address", async function () {
      await votingSystem.transferOwnership(admin2.address);
      expect(await votingSystem.owner()).to.equal(admin2.address);
    });

    it("Should revert transferring to zero address", async function () {
      await expect(
        votingSystem.transferOwnership(ethers.ZeroAddress)
      ).to.be.revertedWith("VotingSystem: zero address");
    });

    it("Should revert if called by non-owner", async function () {
      await expect(
        votingSystem.connect(voter1).transferOwnership(voter1.address)
      ).to.be.revertedWithCustomError(votingSystem, "OnlyOwner");
    });
  });
});

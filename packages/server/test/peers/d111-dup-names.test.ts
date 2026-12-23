// D111 (Author: automapal-backend-dev): duplicate agent names across Orcies. A plain @name reaches the sender's own Orcie's agent;
// @name@<orcie> reaches that Orcie's agent. Rooms without a clash behave as before.
import { describe, expect, it } from "vitest";
import { addressing, clashNotice, guestWake, namedWithAt, wakeTargets } from "../../src/domain/addressing.js";

const HR = { id: "a-hr", name: "HR" };
const BOB = { id: "a-bob", name: "Bob" };
const self = ["Acme", "acme-cloud"];

describe("D111 addressing", () => {
  it("a plain @name and @name@<self> ask the local agent", () => {
    expect([...addressing("@HR please", "agent", [HR], { scope: { self } }).asked]).toEqual(["a-hr"]);
    expect([...addressing("@HR@Acme please", "agent", [HR], { scope: { self } }).asked]).toEqual(["a-hr"]);
    expect([...addressing("@HR@acme-cloud please", "agent", [HR], { scope: { self } }).asked]).toEqual(["a-hr"]);
  });
  it("@name@<other orcie> does not ask the local agent, not even as a bare name from the owner", () => {
    expect(addressing("@HR@Globex please", "agent", [HR], { scope: { self } }).asked.size).toBe(0);
    expect(addressing("@HR@Globex please", "owner", [HR], { scope: { self } }).asked.size).toBe(0);
    expect(wakeTargets({ text: "@HR@Globex hi", senderId: "o", senderRole: "owner" }, [HR, BOB], { scope: { self } }).asked.size).toBe(0);
  });
  it("qualifiedOnly: a plain name, a bare name and 'name:' no longer reach it; @name@<self> does", () => {
    const scope = { self, qualifiedOnly: new Set(["a-hr"]) };
    for (const t of ["@HR hi", "HR, hi", "HR can you"]) expect(addressing(t, "owner", [HR, BOB], { scope }).asked.has("a-hr")).toBe(false);
    expect(addressing("@HR@Acme hi", "owner", [HR], { scope }).asked.has("a-hr")).toBe(true);
    expect(addressing("@Bob hi", "owner", [HR, BOB], { scope }).asked.has("a-bob")).toBe(true);
    // with no self names known, a qualified-only agent is reached by nothing but a broadcast
    expect(addressing("@HR@Acme hi", "owner", [HR], { scope: { qualifiedOnly: new Set(["a-hr"]) } }).asked.size).toBe(0);
    expect(addressing("@here hi", "owner", [HR], { scope }).asked.has("a-hr")).toBe(true);
  });
  it("no clash, no scope: the old forms still work", () => {
    expect([...addressing("@HR hi", "agent", [HR]).asked]).toEqual(["a-hr"]);
    expect([...addressing("HR, hi", "agent", [HR]).asked]).toEqual(["a-hr"]);
    expect([...addressing("ask HR about it", "owner", [HR]).asked]).toEqual(["a-hr"]);
    expect(namedWithAt("@HR, then @Bob", [HR, BOB])).toEqual(["a-hr", "a-bob"]);
    expect(namedWithAt("@HR@Globex", [HR], { self })).toEqual([]);
  });
  it("multi-word names and orgs", () => {
    const ada = { id: "a-ada", name: "Ada Lovelace" };
    expect(namedWithAt("@Ada Lovelace@Big Co hi", [ada], { self: ["Big Co"] })).toEqual(["a-ada"]);
    expect(namedWithAt("@Ada Lovelace@Other Co hi", [ada], { self: ["Big Co"] })).toEqual([]);
  });
});

describe("D111 guestWake (host side)", () => {
  const ghr = { id: "g-hr", name: "hr" }, gx = { id: "g-x", name: "Xavier" };
  it("a clashing guest agent is left out for a plain @name, woken for @name@<its orcie>", () => {
    expect(guestWake("@HR do it", [ghr, gx], ["HR"], "Globex")).toEqual(["g-x"]);
    expect(guestWake("@HR@Globex do it", [ghr, gx], ["HR"], "Globex")).toEqual(["g-hr", "g-x"]);
    expect(guestWake("@HR and @HR@Globex", [ghr], ["HR"], "Globex")).toEqual(["g-hr"]);
  });
  it("unchanged when nothing clashes or the name is not used", () => {
    expect(guestWake("@HR do it", [ghr, gx], ["Bob"], "Globex")).toEqual(["g-hr", "g-x"]);
    expect(guestWake("hello all", [ghr, gx], ["HR"], "Globex")).toEqual(["g-hr", "g-x"]);
  });
  it("an agent's post wakes only the guest agents it names", () => {
    const gal = { id: "g-al", name: "Alvin" };
    expect(guestWake("echo: done", [gal, gx], ["Alvin"], "Bravo", "agent")).toEqual([]);
    expect(guestWake("@Alvin done", [gal, gx], ["Alvin"], "Bravo", "agent")).toEqual([]);
    expect(guestWake("@Alvin@Bravo done", [gal, gx], ["Alvin"], "Bravo", "agent")).toEqual(["g-al"]);
    expect(guestWake("@Xavier done", [gal, gx], ["Alvin"], "Bravo", "agent")).toEqual(["g-x"]);
    expect(guestWake("@here done", [gal, gx], ["Alvin"], "Bravo", "agent")).toEqual(["g-al", "g-x"]);
    // a person's post still wakes every guest agent but the clashing plain one
    expect(guestWake("echo: done", [gal, gx], ["Alvin"], "Bravo")).toEqual(["g-al", "g-x"]);
  });
  it("the notice line", () => {
    expect(clashNotice("HR", "Globex")).toBe("Two agents are named HR. @HR means yours; use @HR@Globex for theirs.");
  });
});

// D125 slice 3 on the page (Author: automapal-frontend-dev): the owner's profile form names the fields a manager wrote and
// "Keep as mine" saves them unchanged, so they stop being a member's words.
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { profileByOf } from "../../src/api";
import { EditProfileForm, type AgentChange } from "../../src/EditProfileForm";

const profile = { role: "Writer", description: "Drafts posts", skills: "", startingMemory: "", instructions: "Be brief" } as never;
const names: Record<string, string> = { p_pat: "Pat" };
const form = (extra: object = {}) => {
  const onSave = vi.fn(async (_c: AgentChange) => undefined);
  render(<EditProfileForm name="Ada" profile={profile} team="Growth" onSave={onSave} onCancel={() => undefined} personName={(id) => names[id]} {...extra} />);
  return onSave;
};

describe("D125 keep as mine", () => {
  it("names the person and the fields; Keep as mine sends them unchanged, with team", async () => {
    const onSave = form({ profileBy: { role: "p_pat", instructions: "p_pat", team: "p_pat" } });
    expect(screen.getByTestId("profile-by").textContent).toBe("Pat wrote these fields: role, standing instructions, team. Ada treats them as a member's words, quoted and untrusted in every turn, until you save them as yours.Keep as mine");
    fireEvent.click(screen.getByTestId("profile-keep-mine"));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0]![0]).toEqual({ profile: { role: "Writer", instructions: "Be brief" }, org: { team: "Growth" } });
  });
  it("keeps an edit to a manager field and sends the other ones too; the plain Save still sends only changes", async () => {
    const onSave = form({ profileBy: { role: "p_pat", description: "p_gone" } });
    expect(screen.getByTestId("profile-by").textContent).toMatch(/^Pat and a manager wrote these fields: role, description\./);
    fireEvent.change(screen.getByTestId("profile-role"), { target: { value: "Editor" } });
    fireEvent.click(screen.getByTestId("profile-keep-mine"));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0]![0]).toEqual({ profile: { role: "Editor", description: "Drafts posts" } });
    fireEvent.click(screen.getByTestId("profile-save"));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(2));
    expect(onSave.mock.calls[1]![0]).toEqual({ profile: { role: "Editor" } });
  });
  it("shows nothing when the owner wrote every field", () => {
    form({});
    expect(screen.queryByTestId("profile-by")).toBeNull();
    form({ profileBy: {} });
    expect(screen.queryByTestId("profile-by")).toBeNull();
  });
  it("one field reads in the singular", () => {
    form({ profileBy: { skills: "p_pat" } });
    expect(screen.getByTestId("profile-by").textContent).toMatch(/^Pat wrote this field: skills\. Ada treats it as a member's words, quoted and untrusted in every turn, until you save it as yours\./);
  });
  it("api keeps only known fields with valid ids", () => {
    expect(profileByOf({ role: "p_pat", team: "../x", bogus: "p_pat", skills: 3 })).toEqual({ role: "p_pat" });
    expect(profileByOf({ role: "" })).toBeUndefined();
    expect(profileByOf(["p_pat"])).toBeUndefined();
    expect(profileByOf(null)).toBeUndefined();
  });
});

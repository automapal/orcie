// D106 part 4: the agent's rooms on its Profile, from the conversation list (no new server route).
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { EditProfileForm } from "../../src/EditProfileForm";

const profile = { role: "Writer", description: "", skills: [], startingMemory: "", instructions: "" } as never;
const form = (extra: object) => render(<EditProfileForm name="Ada" profile={profile} onSave={async () => undefined} onCancel={() => undefined} {...extra} />);

describe("Profile: its rooms (D106 part 4)", () => {
  it("lists each room by name; a click opens it", () => {
    const onOpenRoom = vi.fn();
    form({ rooms: [{ id: "r1", title: "general" }, { id: "r2", title: "launch <b>plan</b>" }], onOpenRoom });
    const rows = screen.getAllByTestId("profile-room");
    expect(rows.map((r) => r.textContent)).toEqual(["# general", "# launch <b>plan</b>"]);
    expect(screen.getByTestId("profile-rooms").querySelector("b")).toBeNull();
    fireEvent.click(rows[1]!);
    expect(onOpenRoom).toHaveBeenCalledWith("r2");
  });

  it("says so when it is in no room", () => {
    form({ rooms: [] });
    expect(screen.getByTestId("profile-rooms-none")).toHaveTextContent("Ada isn't in any room yet.");
    expect(screen.queryByTestId("profile-room")).toBeNull();
  });

  it("with unsaved changes the rooms are plain text, so leaving can't drop them", () => {
    const onOpenRoom = vi.fn();
    form({ rooms: [{ id: "r1", title: "general" }], onOpenRoom });
    fireEvent.change(screen.getByTestId("profile-role"), { target: { value: "Editor" } });
    const row = screen.getByTestId("profile-room");
    expect(row.tagName).toBe("SPAN");
    fireEvent.click(row);
    expect(onOpenRoom).not.toHaveBeenCalled();
    expect(screen.getByTestId("profile-rooms-dirty")).toHaveTextContent("Save or cancel your changes to open a room.");
  });

  it("shows a room's purpose under its name as plain text, none when unset", () => {
    form({ rooms: [{ id: "r1", title: "general", purpose: "Ship the <i>launch</i>" }, { id: "r2", title: "misc" }], onOpenRoom: vi.fn() });
    const p = screen.getAllByTestId("profile-room-purpose");
    expect(p.map((x) => x.textContent)).toEqual(["Ship the <i>launch</i>"]);
    expect(p[0]).toHaveAttribute("title", "Ship the <i>launch</i>");
    expect(screen.getByTestId("profile-rooms").querySelector("i")).toBeNull();
  });

  it("without a list the section is not shown", () => {
    form({});
    expect(screen.queryByTestId("profile-rooms")).toBeNull();
  });
});

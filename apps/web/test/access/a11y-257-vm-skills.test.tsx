// #257 [automapal-orcie-frontend]: Settings → Docker VM and an agent's skills by screen reader, in English and 简体中文. The busy
// buttons keep focus while they work (aria-disabled, one press), a status line says what is happening, each refusal describes
// the control it is about, and two skills sections don't share a heading id.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, type Api } from "../../src/api";
import type { LocalSkillsView, VmDetail, VmStatus } from "../../src/contract";
import { SkillsSection } from "../../src/SkillsSection";
import { VmSection } from "../../src/VmSection";
import { setLocale, t } from "../../src/i18n";

beforeEach(() => { vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); act(() => setLocale("en")); });

const noop = () => undefined;
const press = (el: HTMLElement) => { act(() => el.focus()); fireEvent.click(el); };
/** A promise the test settles. */
function gate<T>() {
  let fail: (e: unknown) => void = noop, ok: (v: T) => void = noop;
  const p = new Promise<T>((yes, no) => { ok = yes; fail = no; });
  return { p, ok, fail };
}

const detail: VmDetail = {
  host: { cpus: 10, memGiB: 32 },
  vm: { cpus: 4, memGiB: 8, diskGiB: 100, memUsedGiB: 5, diskUsedGiB: 50 },
  defaults: { cpus: 4, memGiB: 12, diskGiB: 200 },
  recommendedMax: { cpus: 8, memGiB: 24, diskGiB: 400 },
  agentsCeiling: { cpus: 12, memGiB: 20 },
  alsoStops: [], others: [], browsers: 0, suggestedMemGiB: 0,
} as VmDetail;
const vm = (o: Partial<VmStatus> = {}): VmStatus => ({ runtime: "colima", state: "ok", warnings: [], diskFreeGiB: 50, detail, ...o });

const skill = (name: string, extra: object = {}) => ({ name, source: { kind: "user" }, description: "", files: 3, bytes: 2048, ...extra });
const view = (o: Partial<LocalSkillsView> = {}) => ({ skills: [skill("pdf"), skill("huge", { refused: "over 200 files" })], picked: [], folders: [], diff: { added: [], changed: [], removed: [] }, ...o }) as unknown as LocalSkillsView;

describe.each(["en", "zh-CN"] as const)("#257 Docker VM and skills (%s)", (locale) => {
  const go = () => act(() => setLocale(locale));

  it("VM: Restart and resize keeps focus while it works, says so, and a refusal describes it and Resize", async () => {
    go();
    const g = gate<never>();
    const vmResize = vi.fn(() => g.p);
    render(<VmSection api={{ vmStatus: vi.fn(async () => vm()), vmResize } as unknown as Api} onSignedOut={noop} pollMs={0} />);
    fireEvent.click(await screen.findByTestId("vm-cpus-more"));
    press(screen.getByTestId("vm-resize"));
    const now = screen.getByTestId("vm-resize-now");
    const status = screen.getByTestId("vm-status");
    expect(status).toHaveAttribute("role", "status");
    expect(status).toHaveTextContent("");
    press(now);
    await waitFor(() => expect(now).toHaveAttribute("aria-disabled", "true"));
    expect(now).toHaveFocus();
    expect(status).toHaveTextContent(t("settings.vm.resizing"));
    fireEvent.click(now);
    expect(vmResize).toHaveBeenCalledTimes(1);
    await act(async () => { g.fail(new ApiError(409, "busy")); });
    const note = await screen.findByTestId("vm-note");
    expect(now).toHaveFocus();
    expect(now).toHaveAccessibleDescription(t("settings.vm.err.busy"));
    expect(note).toHaveTextContent(t("settings.vm.err.busy"));
    expect(status).toHaveTextContent("");
    fireEvent.click(screen.getByTestId("vm-resize-cancel"));
    expect(screen.getByTestId("vm-resize")).toHaveAccessibleDescription(t("settings.vm.err.busy"));
  });

  it("VM: the last failed resize describes Resize", async () => {
    go();
    render(<VmSection api={{ vmStatus: vi.fn(async () => vm({ state: "failed", reason: "disk full" })), vmResize: vi.fn() } as unknown as Api} onSignedOut={noop} pollMs={0} />);
    const failed = await screen.findByTestId("vm-failed");
    const resize = screen.getByTestId("vm-resize");
    expect(resize.getAttribute("aria-describedby")!.split(" ")).toContain(failed.id);
    expect(resize).toHaveAccessibleDescription(`${t("settings.vm.resizeWhy.same")} ${failed.textContent}`);
  });

  it("skills: Review and Copy keep focus while they work, say so, and a refusal describes them; ids are unique", async () => {
    go();
    const save = gate<never>();
    const localSkills = vi.fn(async (_a: string, q: { names?: readonly string[] }) => q.names ? view({ diff: { added: ["pdf/SKILL.md"], changed: [], removed: [] } }) : view());
    const setAgentSkills = vi.fn(() => save.p);
    const api = { localSkills, setAgentSkills } as unknown as Api;
    render(<>
      <div data-testid="one"><SkillsSection api={api} agentId="a1" name="Ada" /></div>
      <div data-testid="two"><SkillsSection api={api} agentId="a2" name="Bo" /></div>
    </>);
    const one = within(screen.getByTestId("one")), two = within(screen.getByTestId("two"));
    await one.findAllByTestId("skill");
    await two.findAllByTestId("skill");
    expect(one.getByRole("region", { name: t("skills.title") })).toBe(one.getByTestId("skills"));
    expect(one.getByRole("heading").id).not.toBe(two.getByRole("heading").id);
    // A skill that can't be copied is described by the line saying why.
    const [, huge] = one.getAllByTestId("skill-pick");
    expect(huge).toHaveAccessibleDescription(one.getAllByTestId("skill-refused")[0]!.textContent!);

    fireEvent.click(one.getAllByTestId("skill-pick")[0]!);
    press(one.getByTestId("skills-review-open"));
    const confirm = await one.findByTestId("skills-confirm");
    const status = one.getByTestId("skills-status");
    expect(status).toHaveAttribute("role", "status");
    press(confirm);
    await waitFor(() => expect(confirm).toHaveAttribute("aria-disabled", "true"));
    expect(confirm).not.toBeDisabled();
    expect(confirm).toHaveFocus();
    expect(status).toHaveTextContent(t("profile.saving"));
    fireEvent.click(confirm);
    fireEvent.click(one.getByTestId("skills-review-cancel"));
    expect(setAgentSkills).toHaveBeenCalledTimes(1);
    expect(one.getByTestId("skills-review")).toBeInTheDocument();
    await act(async () => { save.fail(new ApiError(500, "oops")); });
    const err = await one.findByTestId("skills-error");
    expect(confirm).toHaveAccessibleDescription(err.textContent!);
    expect(status).toHaveTextContent("");
  });

  it("skills: the folder field is described by its hint and its error, and Add stays focusable", async () => {
    go();
    render(<SkillsSection api={{ localSkills: vi.fn(async () => view()) } as unknown as Api} agentId="a1" name="Ada" />);
    const input = await screen.findByTestId("skills-folder");
    const add = screen.getByTestId("skills-folder-add");
    expect(input).toHaveAccessibleDescription(t("skills.addFolderHint"));
    expect(add).toHaveAttribute("aria-disabled", "true");
    expect(add).not.toBeDisabled();
    fireEvent.change(input, { target: { value: "not/absolute" } });
    press(add);
    const err = await screen.findByTestId("skills-folder-error");
    expect(input).toHaveAccessibleDescription(`${t("skills.addFolderHint")} ${err.textContent}`);
    expect(add).toHaveAccessibleDescription(err.textContent!);
    expect(add).toHaveFocus();
  });

  it("skills: a load error describes its Try again button", async () => {
    go();
    render(<SkillsSection api={{ localSkills: vi.fn(async () => { throw new ApiError(500, "oops"); }) } as unknown as Api} agentId="a1" name="Ada" />);
    const err = await screen.findByTestId("skills-load-error");
    const retry = within(err).getByTestId("skills-retry");
    expect(retry).toHaveAccessibleDescription(t("common.tryAgain"));
  });
});

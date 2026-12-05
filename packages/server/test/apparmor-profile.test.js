import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// D58 (QA's rule for the browser sidecar's AppArmor profile): the shipped `orcie-browser` profile is moby's pinned docker-default
// with nothing added but what Chromium's sandbox needs. Rules are compared, comments and blank lines are not.
const dir = new URL("../../browser/apparmor/", import.meta.url);
const TEMPLATE = "moby-template-v0.2.1.go.txt";
const ROOT_DIR = new URL("../../../", import.meta.url).pathname;
/** moby/profiles/apparmor v0.2.1 template.go, as vendored in Docker 29.5.2 (moby 568f755). Bumping it is a reviewed change. */
const TEMPLATE_SHA256 = "2e9f9780a9b64d4f547f8563399d1147b22d810d973701688b5eb4cb0ec46168";
/** Renders the template the way moby does on a host that has the abi, tunables and abstractions files, as Ubuntu does. */
function renderDockerDefault(src, name) {
    const tpl = src.split("const baseTemplate = `")[1].split("`")[0];
    const out = tpl
        .replace("{{if .Abi}}abi <{{.Abi}}>,\n{{- end}}", "abi <abi/3.0>,")
        .replace("{{range $value := .Imports}}\n{{$value}}\n{{- end}}", "\n#include <tunables/global>")
        .replace("{{- range $value := .InnerImports}}\n  {{$value}}\n{{- end}}{{if .InnerImports}}\n{{end}}", "\n  #include <abstractions/base>\n")
        .replaceAll("{{.Name}}", name)
        .replaceAll("{{.DaemonProfile}}", "unconfined");
    if (out.includes("{{"))
        throw new Error("the pinned template has a construct this renderer doesn't know: review the bump");
    return out;
}
const rules = (p) => p.split("\n").map((l) => l.replace(/#(?!include\b).*$/, "").trim()).filter(Boolean);
describe("orcie-browser AppArmor profile (D58)", () => {
    const src = readFileSync(new URL(TEMPLATE, dir), "utf8");
    const ours = rules(readFileSync(new URL("orcie-browser", dir), "utf8"));
    const base = rules(renderDockerDefault(src, "orcie-browser"));
    it("starts from the pinned moby template", () => {
        expect(createHash("sha256").update(src).digest("hex")).toBe(TEMPLATE_SHA256);
    });
    it("differs from docker-default only by ABI 4.0, userns and unix", () => {
        const removed = base.filter((r) => !ours.includes(r));
        const added = ours.filter((r) => !base.includes(r));
        expect(removed).toEqual(["abi <abi/3.0>,"]);
        expect(added.sort()).toEqual(["abi <abi/4.0>,", "unix,", "userns,"]);
        // Same rules in the same order otherwise, so nothing was reordered into a different meaning.
        expect(ours.filter((r) => !added.includes(r))).toEqual(base.filter((r) => !removed.includes(r)));
    });
    it("signal and ptrace peers name orcie-browser only, never docker-default (QA)", () => {
        const peers = ours.filter((r) => r.includes("peer="));
        expect(peers.filter((r) => /peer="?orcie-browser"?/.test(r))).toHaveLength(2);
        expect(peers.some((r) => r.includes("docker-default"))).toBe(false);
    });
    it("the sidecar's seccomp profile allows what the sandbox needs: clone and unshare with no argument filter or capability (QA)", () => {
        const sc = JSON.parse(readFileSync(new URL("../seccomp/chromium.json", dir), "utf8"));
        const open = sc.syscalls.filter((s) => s.action === "SCMP_ACT_ALLOW" && !s.args && Object.keys(s.includes ?? {}).length === 0);
        for (const n of ["clone", "unshare"])
            expect(open.some((s) => s.names.includes(n)), n).toBe(true);
    });
    it("keeps every deny of docker-default, and adds no allow beyond the two", () => {
        for (const r of base.filter((x) => x.startsWith("deny ")))
            expect(ours).toContain(r);
        expect(ours.filter((r) => /^(capability|mount|ptrace|pivot_root|change_profile)\b/.test(r) && !base.includes(r))).toEqual([]);
    });
});
// D60 with QA's narrowing: only an exact `unconfined` makes browser-live "host only"; any other value is red.
describe("browser-live: what the sidecar's AppArmor attr means (tools/ci-docker/live-attr.sh)", () => {
    const verdict = (attr) => execFileSync("bash", ["-c", `. tools/ci-docker/live-attr.sh; live_attr_verdict "$1"`, "x", attr], { cwd: ROOT_DIR, encoding: "utf8" }).trim();
    it.each([
        ["orcie-browser (enforce)", "run"],
        ["unconfined", "host"],
        ["docker-default (enforce)", "red"],
        ["some-other-profile (enforce)", "red"],
        ["orcie-browser (complain)", "red"],
        ["", "red"],
        ["unconfined ", "red"],
    ])("%j -> %s", (attr, want) => { expect(verdict(attr)).toBe(want); });
    // As jobs.sh reads it: the kernel's trailing newline (NUL is dropped too) is cleaned first, nothing else.
    const cleaned = (raw) => execFileSync("bash", ["-c", `. tools/ci-docker/live-attr.sh; live_attr_verdict "$(live_attr_clean "$1")"`, "x", raw], { cwd: ROOT_DIR, encoding: "utf8" }).trim();
    it.each([["unconfined\n", "host"], ["orcie-browser (enforce)\n", "run"], ["docker-default (enforce)\n", "red"], ["\n", "red"]])("read %j -> %s", (raw, want) => {
        expect(cleaned(raw)).toBe(want);
    });
});

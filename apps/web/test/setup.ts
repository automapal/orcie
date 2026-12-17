import "@testing-library/jest-dom/vitest";
import { configure } from "@testing-library/react";

// QA: findBy*/waitFor give up after 1 s by default, which failed claude-signin's beforeunload test once under full CI load
// (passes alone). 15 s since 0.1.105-0.1.107 were held by 5 s waits (twofa, people, member-live) under the release run's load. A deadline, not a speed: a passing wait returns as soon as it holds.
configure({ asyncUtilTimeout: 15_000 });

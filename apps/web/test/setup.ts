import "@testing-library/jest-dom/vitest";
import { configure } from "@testing-library/react";

// QA: findBy*/waitFor give up after 1 s by default, which failed claude-signin's beforeunload test once under full CI load
// (passes alone). A deadline, not a speed: a passing wait returns as soon as it holds.
configure({ asyncUtilTimeout: 5000 });

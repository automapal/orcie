// Time for everything this instance sends to or checks from a cloud. With the local test cloud (a real cloud server checking real time,
// 30 s of skew) it is the real clock, not the app clock that the test helper owner() moves 30 s per call. Everywhere else it is the
// app's clock, which in production is the system clock, so nothing changes there.
export const cloudClockMs = (localCloud: boolean, app: () => number, real: () => number = Date.now): (() => number) => (localCloud ? real : app);

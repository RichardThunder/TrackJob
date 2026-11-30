import { scenario } from "./workspace-scenario.mjs";
const { cold, ...metrics } = await scenario("profile");
const context = await scenario("context");
console.log(
  JSON.stringify({
    scheme: "C",
    coldOpen3WorkspacesMs: cold,
    ...metrics,
    modeComparison: {
      profileColdOpen3Ms: cold,
      contextColdOpen3Ms: context.cold,
      contextChromiumMainProcesses: context.activeChromiumMainProcesses,
      contextChromiumProcesses: context.activeChromiumProcesses,
    },
  }),
);

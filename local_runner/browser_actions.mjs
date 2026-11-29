// Executed inside ego-browser's documented Node.js runtime. INPUT is provided via stdin.
const old = input.space
  ? (await listTaskSpaces()).find((x) => x.id === Number(input.space))
  : undefined;
if (input.space && !old)
  throw Error("原工作空间已关闭，请在工作台确认恢复位置");
if (old?.ownership === "agentDelegatedToUser" && !input.resume)
  throw Error("浏览器正由用户接手");
const task =
  old?.ownership === "agentDelegatedToUser"
    ? await takeOverTaskSpace(old.id)
    : old?.ownership === "user"
      ? await claimTaskSpace(old.id)
      : await taskSpace(old?.id ?? input.name);
const page =
  (await task.pages())[0] ?? (await task.adopt((await task.tabs())[0].page));
try {
  const result = await runBrowserOperation(input, task, page, () => page.screenshot({ path: input.path }));
  console.log(
    "WF_RESULT " + JSON.stringify({ ok: true, space: task.spaceId, result }),
  );
} catch (err) {
  if (input.op === "source") { try { await task.handOff(); } catch {} }
  console.log(
    "WF_RESULT " +
      JSON.stringify({
        ok: false,
        space: task.spaceId,
        reason: "页面未达到预期状态，请检查原空间",
      }),
  );
}

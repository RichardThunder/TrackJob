#!/usr/bin/env node
import { runMcpCli } from "../src/mcp-cli.mjs";

process.exitCode = await runMcpCli(process.argv.slice(2), process.env);

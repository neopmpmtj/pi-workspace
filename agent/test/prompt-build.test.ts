import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { readPromptBuild } from "../src/global-config.ts";
import { promptBuildFromFile, promptRecallFromSection } from "../src/prompt-build.ts";
import type { PromptBuildFile } from "../src/prompt-build-file.ts";

/** A module read: six modes like the live file, one selected. */
function moduleOf(over: Partial<PromptBuildFile> = {}): PromptBuildFile {
  return {
    enabled: true,
    selected: "2-Development",
    modes: {
      "1-Personal": { prompt: "", config: {} },
      "2-Development": { prompt: "stay brief", config: {} },
      "3-Work": { prompt: "", config: {} },
      "4-Automatic": { prompt: "", config: {} },
      "5-Research": { prompt: "stay sourced", config: { tone: "long" } },
      "6-Plan": { prompt: "plan first", config: {} },
    },
    recall: null,
    ...over,
  };
}

const MODULE = (body: string) => `
SELECTED = ${JSON.stringify("6-Plan")}
ENABLED = True
MODES = {
${body}
}
RECALL = {"enabled": True, "last-n-interactions": 2, "maxChars": 900}
`;

async function withModule<T>(run: (configFile: string, env: NodeJS.ProcessEnv) => Promise<T>): Promise<T> {
  const root = await mkdtemp(path.join(tmpdir(), "cos-agent-prompt-build-"));
  const grouped = path.join(root, "grouped");
  const agent = path.join(grouped, "agent");
  try {
    await mkdir(agent, { recursive: true });
    return await run(path.join(grouped, "prompt_build_config.py"), { PI_CODING_AGENT_DIR: agent });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

describe("promptBuild from prompt_build_config.py", () => {
  it("renders the selected mode alone", () => {
    const result = promptBuildFromFile(moduleOf());
    assert.equal(result.conflict, null);
    assert.equal(result.section, "2-Development\nstay brief");
  });

  it("appends the config only when it has fields", () => {
    const result = promptBuildFromFile(moduleOf({ selected: "5-Research" }));
    assert.equal(result.section, `5-Research\nstay sourced\n${JSON.stringify({ tone: "long" }, null, 2)}`);
  });

  it("keeps a multi-line prompt intact", () => {
    const prompt = "Plan:\n1. read\n2. write\n\nApprove and I'll run it.";
    const result = promptBuildFromFile(moduleOf({
      selected: "6-Plan",
      modes: { "6-Plan": { prompt, config: {} } },
    }));
    assert.equal(result.section, `6-Plan\n${prompt}`);
  });

  it("is silent when ENABLED is false, whatever is selected", () => {
    const result = promptBuildFromFile(moduleOf({ enabled: false }));
    assert.deepEqual(result, { section: null, conflict: null, recall: null });
  });

  it("conflicts on an empty selection instead of guessing a mode", () => {
    const result = promptBuildFromFile(moduleOf({ selected: "" }));
    assert.equal(result.section, null);
    assert.match(result.conflict ?? "", /no mode selected/);
  });

  it("conflicts on a selection that is not in MODES, naming the known ones", () => {
    const result = promptBuildFromFile(moduleOf({ selected: "7-Blend" }));
    assert.equal(result.section, null);
    assert.match(result.conflict ?? "", /SELECTED "7-Blend" is not in MODES/);
    assert.match(result.conflict ?? "", /6-Plan/);
  });

  it("sets no section for a blank prompt and an empty config, without a conflict", () => {
    const result = promptBuildFromFile(moduleOf({ selected: "3-Work" }));
    assert.equal(result.conflict, null);
    assert.equal(result.section, null);
  });

  it("carries the recall slice through unchanged", () => {
    const result = promptBuildFromFile(moduleOf({ recall: { enabled: true, "last-n-interactions": 4 } }));
    assert.deepEqual(result.recall, { interactions: 4, maxChars: 0 });
  });

  it("reads the real module through the python probe, and stays off when it cannot run", async () => {
    await withModule(async (configFile, env) => {
      assert.equal(await readPromptBuild(env), null, "no module yet");

      await writeFile(configFile, MODULE('  "6-Plan": {"prompt": "plan first", "config": {}},\n'), "utf8");
      const read = await readPromptBuild(env);
      assert.equal(read?.conflict, null);
      assert.equal(read?.section, "6-Plan\nplan first");
      assert.deepEqual(read?.recall, { interactions: 2, maxChars: 900 });

      // A module that does not compile is not a turn-ending error: no section, no throw.
      await writeFile(configFile, "SELECTED = \n", "utf8");
      assert.equal(await readPromptBuild(env), null);
    });
  });
});

describe("promptBuild recall slice", () => {
  it("is off unless enabled is boolean true", () => {
    assert.equal(promptRecallFromSection({ enabled: false, "last-n-interactions": 3 }), null);
    assert.equal(promptRecallFromSection({ enabled: "true", "last-n-interactions": 3 }), null);
    assert.equal(promptRecallFromSection({}), null);
    assert.equal(promptRecallFromSection(null), null);
  });

  it("defaults to 3 exchanges and no cap", () => {
    assert.deepEqual(promptRecallFromSection({ enabled: true }), { interactions: 3, maxChars: 0 });
  });

  it("takes the count and the cap from the file, and refuses a zero count", () => {
    assert.deepEqual(
      promptRecallFromSection({ enabled: true, "last-n-interactions": 5, maxChars: 1200 }),
      { interactions: 5, maxChars: 1200 },
    );
    assert.equal(promptRecallFromSection({ enabled: true, "last-n-interactions": 0 }), null);
    assert.equal(promptRecallFromSection({ enabled: true, "last-n-interactions": -2 }), null);
  });
});

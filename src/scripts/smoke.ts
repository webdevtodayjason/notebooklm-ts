import { mkdir } from "node:fs/promises";
import path from "node:path";

import { NotebookLMClient } from "../client.js";
import { ReportFormat } from "../rpc/types.js";

function parseBooleanEnv(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) {
    return fallback;
  }

  const lowered = value.trim().toLowerCase();
  if (["1", "true", "yes", "y", "on"].includes(lowered)) {
    return true;
  }
  if (["0", "false", "no", "n", "off"].includes(lowered)) {
    return false;
  }

  return fallback;
}

function parseIntegerEnv(value: string | undefined, fallback: number): number {
  if (!value) {
    return fallback;
  }

  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function isoStamp(): string {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

async function run(): Promise<void> {
  const authPath = process.env.NOTEBOOKLM_SMOKE_AUTH_PATH || process.env.NOTEBOOKLM_AUTH_JSON;
  const existingNotebookId = process.env.NOTEBOOKLM_SMOKE_NOTEBOOK_ID?.trim() || null;
  const cleanupCreatedNotebook = parseBooleanEnv(process.env.NOTEBOOKLM_SMOKE_CLEANUP, true);
  const sourceWaitTimeoutSeconds = parseIntegerEnv(
    process.env.NOTEBOOKLM_SMOKE_SOURCE_TIMEOUT_SECONDS,
    180,
  );
  const artifactTimeoutSeconds = parseIntegerEnv(
    process.env.NOTEBOOKLM_SMOKE_ARTIFACT_TIMEOUT_SECONDS,
    600,
  );
  const outputDir = path.resolve(
    process.env.NOTEBOOKLM_SMOKE_OUTPUT_DIR || path.join("tmp", "notebooklm-smoke"),
  );
  const language = process.env.NOTEBOOKLM_SMOKE_LANGUAGE || "en";

  console.log("[smoke] Starting NotebookLM smoke flow");
  console.log(`[smoke] Auth path: ${authPath ?? "(default storage path)"}`);
  console.log(`[smoke] Output directory: ${outputDir}`);

  const client = await NotebookLMClient.fromStorage(authPath || undefined);
  await client.open();

  let createdNotebookId: string | null = null;
  let notebookId = existingNotebookId;

  try {
    if (!notebookId) {
      const notebook = await client.notebooks.create(`TS Port Smoke ${isoStamp()}`);
      notebookId = notebook.id;
      createdNotebookId = notebook.id;
      console.log(`[smoke] Created notebook: ${notebook.id}`);
    } else {
      console.log(`[smoke] Using existing notebook: ${notebookId}`);
    }

    const sourceTitle = `Smoke Source ${isoStamp()}`;
    const sourceContent = [
      "NotebookLM TypeScript port smoke-test source.",
      "Goal: verify source ingestion, report generation, polling, and download.",
      "This content is intentionally small to keep the flow fast.",
    ].join("\n");

    const source = await client.sources.addText(
      notebookId,
      sourceTitle,
      sourceContent,
      true,
      sourceWaitTimeoutSeconds,
    );
    console.log(`[smoke] Source ready: ${source.id}`);

    const generation = await client.artifacts.generateReport(notebookId, {
      reportFormat: ReportFormat.BRIEFING_DOC,
      sourceIds: [source.id],
      language,
    });
    if (!generation.taskId) {
      throw new Error(`Generation did not return a task ID (status=${generation.status}).`);
    }
    console.log(`[smoke] Report generation task: ${generation.taskId}`);

    const finalStatus = await client.artifacts.waitForCompletion(notebookId, generation.taskId, {
      timeoutSeconds: artifactTimeoutSeconds,
    });
    if (finalStatus.status !== "completed") {
      throw new Error(
        `Report generation ended in status '${finalStatus.status}' (error=${finalStatus.error ?? "none"}).`,
      );
    }
    console.log(`[smoke] Report generation completed: ${generation.taskId}`);

    await mkdir(outputDir, { recursive: true });
    const outputPath = path.join(outputDir, `smoke-report-${isoStamp()}.md`);
    await client.artifacts.downloadReport(notebookId, outputPath, generation.taskId);

    console.log(`[smoke] Downloaded report: ${outputPath}`);
    console.log("[smoke] SUCCESS");
  } finally {
    if (createdNotebookId && cleanupCreatedNotebook) {
      try {
        await client.notebooks.delete(createdNotebookId);
        console.log(`[smoke] Deleted temporary notebook: ${createdNotebookId}`);
      } catch (error) {
        console.warn(
          `[smoke] Failed to delete temporary notebook ${createdNotebookId}: ${(error as Error).message}`,
        );
      }
    }

    await client.close();
    console.log("[smoke] Client closed");
  }
}

void run().catch((error) => {
  const message = error instanceof Error ? error.stack || error.message : String(error);
  console.error(`[smoke] FAILED\n${message}`);
  process.exitCode = 1;
});

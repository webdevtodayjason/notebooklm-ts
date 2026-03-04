import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ArtifactType,
  isMindMapContent,
  parseArtifactFromApiResponse,
  parseMindMapArtifactFromNoteEntry,
  parseNoteFromApiEntry,
  parseReportSuggestionFromApiEntry,
  parseShareStatusFromApiResponse,
} from "../types.js";
import { ArtifactStatus, ShareAccess, SharePermission, ShareViewLevel } from "../rpc/types.js";

test("parseNoteFromApiEntry parses nested note format with timestamp", () => {
  const note = parseNoteFromApiEntry(
    ["note-1", ["note-1", "Body text", [1, "user-1", [1700000000, 0]], null, "Title A"]],
    "nb-1",
  );

  assert.equal(note.id, "note-1");
  assert.equal(note.notebookId, "nb-1");
  assert.equal(note.title, "Title A");
  assert.equal(note.content, "Body text");
  assert.equal(note.createdAt?.getTime(), 1700000000 * 1000);
});

test("parseNoteFromApiEntry parses old flat note format", () => {
  const note = parseNoteFromApiEntry(["note-2", "Legacy body"], "nb-2");

  assert.equal(note.id, "note-2");
  assert.equal(note.notebookId, "nb-2");
  assert.equal(note.title, "");
  assert.equal(note.content, "Legacy body");
  assert.equal(note.createdAt, null);
});

test("mind map detection and conversion helpers", () => {
  assert.equal(isMindMapContent('{"name":"Topic","children":[]}'), true);
  assert.equal(isMindMapContent('{"name":"Topic","nodes":[]}'), true);
  assert.equal(isMindMapContent("plain text"), false);

  const artifact = parseMindMapArtifactFromNoteEntry([
    "mm-1",
    ["mm-1", '{"name":"Topic","children":[]}', [1, "user-1", [1700001111, 0]], null, "Topic"],
  ]);

  assert.ok(artifact);
  assert.equal(artifact?.id, "mm-1");
  assert.equal(artifact?.title, "Topic");
  assert.equal(artifact?.kind, ArtifactType.MIND_MAP);
  assert.equal(artifact?.status, ArtifactStatus.COMPLETED);
  assert.equal(artifact?.createdAt?.getTime(), 1700001111 * 1000);

  const deleted = parseMindMapArtifactFromNoteEntry(["mm-2", null, 2]);
  assert.equal(deleted, null);
});

test("parseArtifactFromApiResponse maps quiz and flashcards variants", () => {
  const quiz = parseArtifactFromApiResponse([
    "a-quiz",
    "Quiz",
    4,
    null,
    3,
    null,
    null,
    null,
    null,
    [null, [2]],
  ]);
  const flashcards = parseArtifactFromApiResponse([
    "a-cards",
    "Flashcards",
    4,
    null,
    3,
    null,
    null,
    null,
    null,
    [null, [1]],
  ]);

  assert.equal(quiz.kind, ArtifactType.QUIZ);
  assert.equal(flashcards.kind, ArtifactType.FLASHCARDS);
});

test("parseReportSuggestionFromApiEntry parses expected fields", () => {
  const suggestion = parseReportSuggestionFromApiEntry([
    "Study Guide",
    "Description",
    null,
    null,
    "Prompt text",
    1,
  ]);

  assert.ok(suggestion);
  assert.equal(suggestion?.title, "Study Guide");
  assert.equal(suggestion?.description, "Description");
  assert.equal(suggestion?.prompt, "Prompt text");
  assert.equal(suggestion?.audienceLevel, 1);
});

test("parseShareStatusFromApiResponse parses users, visibility, and fallback permissions", () => {
  const status = parseShareStatusFromApiResponse(
    [
      [
        ["alice@example.com", 2, [], ["Alice", "https://example.com/alice.png"]],
        ["bob@example.com", 99, [], ["Bob", null]],
      ],
      [1],
      1000,
    ],
    "nb-share-1",
  );

  assert.equal(status.notebookId, "nb-share-1");
  assert.equal(status.isPublic, true);
  assert.equal(status.access, ShareAccess.ANYONE_WITH_LINK);
  assert.equal(status.viewLevel, ShareViewLevel.FULL_NOTEBOOK);
  assert.equal(status.shareUrl, "https://notebooklm.google.com/notebook/nb-share-1");
  assert.equal(status.sharedUsers.length, 2);
  assert.equal(status.sharedUsers[0]?.email, "alice@example.com");
  assert.equal(status.sharedUsers[0]?.permission, SharePermission.EDITOR);
  assert.equal(status.sharedUsers[1]?.permission, SharePermission.VIEWER);
});

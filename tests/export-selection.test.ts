import { describe, expect, it } from "vitest";
import { exportKind, exportReturnKey, exportSelectionKey, readExportReturn, readExportSelection } from "@/lib/export-selection";

const first = "b88aab36-83e7-4083-8aee-b27f84704c43";
const second = "f4e9fe5b-f042-4af8-9193-2b888e9ab078";
const now = 2_000_000;
const choice = { kind: "reading", title: "우리 반 기록장", ids: [second, first, second], savedAt: now };

describe("resume an export after authorization", () => {
  it("reads the title and selection in their saved order", () => {
    expect(readExportSelection(JSON.stringify(choice), now)).toEqual(choice);
  });

  it("keeps legacy page keys isolated and rejects expired or malformed snapshots", () => {
    expect(new Set([
      exportSelectionKey("one", first, 1), exportSelectionKey("two", first, 1),
      exportSelectionKey("one", second, 1), exportSelectionKey("one", first, 2),
    ]).size).toBe(4);
    expect(readExportSelection(JSON.stringify(choice), now + 900_001)).toBeNull();
    expect(readExportSelection(JSON.stringify({ ...choice, includeNames: true }), now)).toBeNull();
  });

  it("stores a recent classroom and page for the account returning from Google", () => {
    const scope = { classroom: second, page: 2, kind: "writing", savedAt: now };
    expect(exportSelectionKey("one", first)).not.toBe(exportSelectionKey("two", first));
    expect(exportSelectionKey("one", first)).not.toBe(exportSelectionKey("one", second));
    expect(exportReturnKey("one")).not.toBe(exportReturnKey("two"));
    expect(readExportReturn(JSON.stringify(scope), now)).toEqual(scope);
    expect(readExportReturn(JSON.stringify(scope), now + 900001)).toBeNull();
    expect(readExportReturn(JSON.stringify({ ...scope, classroom: "https://other.test" }), now)).toBeNull();
    expect(exportKind("drafts", true)).toBe("reading");
    expect(exportKind("drafts", false)).toBe("drafts");
  });
});

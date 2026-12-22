import { expect, test } from "vitest";
import { compareTexts } from "../src/renderer/src/components/worklens/memory-changes";

test("compares memory texts in place", () => {
  expect(compareTexts(["a", "b"], ["a", "b"])).toEqual([]);
  expect(compareTexts(["a", "b", "c"], ["a", "B", "c", "d"])).toEqual([
    { at: 1, old: "b" },
    { at: 3, old: undefined },
  ]);
  expect(compareTexts(["a", "b", "c"], ["a", "c"])).toEqual([
    { at: 1, old: "b", removed: true },
  ]);
  expect(compareTexts(["a"], [])).toEqual([{ at: 0, old: "a", removed: true }]);
  expect(compareTexts([], ["a"])).toEqual([{ at: 0, old: undefined }]);
});

import { Extension, type Editor } from "@tiptap/react";
import type { Node } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

export interface MemoryChanges {
  added: number;
  changed: number;
  removed: number;
}
interface Block {
  text: string;
  from: number;
  to: number;
}
const key = new PluginKey<DecorationSet>("memory-changes");

/** Shows marks over the text. They are never part of what is saved. */
export const MemoryChangeMarks = Extension.create({
  name: "memoryChangeMarks",
  addProseMirrorPlugins: () => [
    new Plugin<DecorationSet>({
      key,
      state: {
        init: () => DecorationSet.empty,
        apply: (tr, marks) =>
          (tr.getMeta(key) as DecorationSet | undefined) ??
          marks.map(tr.mapping, tr.doc),
      },
      props: { decorations: (state) => key.getState(state) },
    }),
  ],
});

function blocks(doc: Node) {
  const found: Block[] = [];
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    const text = node.textBetween(0, node.content.size, "\n", "\n").trim();
    if (text) found.push({ text, from: pos, to: pos + node.nodeSize });
    return false;
  });
  return found;
}

/**
 * Compares two lists of texts. Between texts both have, old and new ones are
 * paired in order; what is left over was removed or added.
 */
export function compareTexts(before: string[], after: string[]) {
  const n = before.length,
    m = after.length;
  const common = Array.from({ length: n + 1 }, () =>
    new Array<number>(m + 1).fill(0),
  );
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      common[i][j] =
        before[i] === after[j]
          ? common[i + 1][j + 1] + 1
          : Math.max(common[i + 1][j], common[i][j + 1]);
  /** `at` is an index in `after`; a removed text was in front of it. */
  const changes: { at: number; old?: string; removed?: boolean }[] = [];
  let i = 0,
    j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && before[i] === after[j]) {
      i++;
      j++;
      continue;
    }
    const olds: string[] = [];
    let end = j;
    while (
      (i < n || end < m) &&
      !(i < n && end < m && before[i] === after[end])
    )
      if (end >= m || (i < n && common[i + 1][end] >= common[i][end + 1]))
        olds.push(before[i++]);
      else end++;
    for (; j < end; j++) changes.push({ at: j, old: olds.shift() });
    for (const old of olds) changes.push({ at: j, old, removed: true });
  }
  return changes;
}

/** Marks how the editor's text differs from `before`, or clears the marks. */
export function markChanges(
  editor: Editor,
  before: string | undefined,
  labels: { added: string; changed: string; removed: string },
): MemoryChanges {
  const count = { added: 0, changed: 0, removed: 0 };
  const doc = editor.state.doc;
  const marks: Decoration[] = [];
  if (before !== undefined && editor.markdown) {
    const old = editor.schema.nodeFromJSON(editor.markdown.parse(before));
    const now = blocks(doc);
    const original = (text: string, kind: "changed" | "removed") => () => {
      const element = document.createElement("del");
      element.className = "memory-original";
      element.contentEditable = "false";
      if (kind === "removed") element.dataset.label = labels.removed;
      element.textContent = text;
      return element;
    };
    for (const { at, old: text, removed } of compareTexts(
      blocks(old).map((b) => b.text),
      now.map((b) => b.text),
    )) {
      const kind = removed ? "removed" : text ? "changed" : "added";
      count[kind]++;
      if (kind !== "removed")
        marks.push(
          Decoration.node(now[at].from, now[at].to, {
            "data-change": kind,
            "data-label": labels[kind],
          }),
        );
      if (text)
        marks.push(
          Decoration.widget(
            kind === "changed"
              ? now[at].to
              : (now[at]?.from ?? doc.content.size),
            original(text, kind as "changed" | "removed"),
            { side: -1 },
          ),
        );
    }
  }
  editor.view.dispatch(
    editor.state.tr
      .setMeta(key, DecorationSet.create(doc, marks))
      .setMeta("addToHistory", false),
  );
  if (marks.length)
    editor.view.dom
      .querySelector("[data-change], .memory-original")
      ?.scrollIntoView({ block: "nearest" });
  return count;
}

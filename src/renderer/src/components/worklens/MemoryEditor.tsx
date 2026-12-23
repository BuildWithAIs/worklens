import {
  useEffect,
  useImperativeHandle,
  type ReactNode,
  type Ref,
} from "react";
import { EditorContent, useEditor, useEditorState } from "@tiptap/react";
import { Placeholder } from "@tiptap/extensions";
import { Markdown } from "@tiptap/markdown";
import StarterKit from "@tiptap/starter-kit";
import { Bold, Heading2, Italic, List, ListOrdered } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Hint } from "@/components/ui/tooltip";
import { useAppTranslation } from "@/i18n";
import {
  MemoryChangeMarks,
  markChanges,
  type MemoryChanges,
} from "./memory-changes";

export interface MemoryEditorHandle {
  /**
   * Replaces the text and returns it as the editor writes it. With `before`,
   * marks what differs from that; without it, clears any marks.
   */
  replace: (
    markdown: string,
    before?: string,
  ) => { text: string; changes: MemoryChanges };
  clearMarks: () => void;
  focus: () => void;
  element: () => HTMLElement;
}

/** Edits Markdown as formatted text. */
export function MemoryEditor({
  ref,
  initial,
  before,
  readOnly,
  notice,
  overlay,
  onLoad,
  onChange,
  onSave,
}: {
  ref: Ref<MemoryEditorHandle>;
  initial: string;
  /** Marks how the initial text differs from this. */
  before?: string;
  readOnly: boolean;
  /** A message about the text, between the toolbar and the text. */
  notice?: ReactNode;
  /** Shown over the dimmed text. */
  overlay?: ReactNode;
  /** Reports the initial text as the editor writes it, to compare against. */
  onLoad: (markdown: string, changes: MemoryChanges) => void;
  onChange: (markdown: string) => void;
  onSave: () => void;
}) {
  const { t } = useAppTranslation();
  const labels = {
    added: t("settings.personal.labelAdded"),
    changed: t("settings.personal.labelChanged"),
    removed: t("settings.personal.labelRemoved"),
  };
  const editor = useEditor({
    extensions: [
      MemoryChangeMarks,
      // Only what the toolbar offers and Markdown can store.
      StarterKit.configure({
        heading: { levels: [1, 2, 3] },
        blockquote: false,
        code: false,
        codeBlock: false,
        horizontalRule: false,
        link: false,
        strike: false,
        underline: false,
      }),
      // A single line break stays a line break.
      Markdown.configure({ markedOptions: { gfm: true, breaks: true } }),
      Placeholder.configure({
        placeholder: t("settings.personal.editorPlaceholder"),
      }),
    ],
    content: initial,
    contentType: "markdown",
    editorProps: {
      attributes: {
        role: "textbox",
        "aria-multiline": "true",
        "aria-label": t("settings.personal.memory"),
        "aria-describedby": "personal-memory-hint",
      },
    },
    onCreate: ({ editor }) =>
      onLoad(editor.getMarkdown(), markChanges(editor, before, labels)),
    onUpdate: ({ editor }) => onChange(editor.getMarkdown()),
  });
  useEffect(() => {
    editor.setEditable(!readOnly, false);
  }, [editor, readOnly]);
  useImperativeHandle(
    ref,
    () => ({
      replace: (markdown, before) => {
        editor.commands.setContent(markdown, {
          contentType: "markdown",
          emitUpdate: false,
        });
        return {
          text: editor.getMarkdown(),
          changes: markChanges(editor, before, labels),
        };
      },
      clearMarks: () => void markChanges(editor, undefined, labels),
      focus: () => void editor.commands.focus(),
      element: () => editor.view.dom,
    }),
    [editor, labels.added],
  );
  const active = useEditorState({
    editor,
    selector: ({ editor }) => ({
      heading: editor.isActive("heading"),
      bold: editor.isActive("bold"),
      italic: editor.isActive("italic"),
      bullets: editor.isActive("bulletList"),
      numbers: editor.isActive("orderedList"),
    }),
  });
  const chain = () => editor.chain().focus();
  const tools = [
    {
      label: t("settings.personal.heading"),
      icon: Heading2,
      on: active.heading,
      run: () => chain().toggleHeading({ level: 2 }).run(),
    },
    {
      label: t("settings.personal.bold"),
      icon: Bold,
      on: active.bold,
      run: () => chain().toggleBold().run(),
    },
    {
      label: t("settings.personal.italic"),
      icon: Italic,
      on: active.italic,
      run: () => chain().toggleItalic().run(),
    },
    {
      label: t("settings.personal.bullets"),
      icon: List,
      on: active.bullets,
      run: () => chain().toggleBulletList().run(),
    },
    {
      label: t("settings.personal.numbers"),
      icon: ListOrdered,
      on: active.numbers,
      run: () => chain().toggleOrderedList().run(),
    },
  ];
  return (
    <>
      <div
        role="toolbar"
        aria-label={t("settings.personal.formatting")}
        className="personal-toolbar"
      >
        {tools.map(({ label, icon: Icon, on, run }) => (
          <Hint key={label} content={label}>
            <Button
              size="icon-sm"
              variant={on ? "secondary" : "ghost"}
              aria-label={label}
              aria-pressed={on}
              disabled={readOnly}
              // Keeps the selection the button is about to format.
              onMouseDown={(event) => event.preventDefault()}
              onClick={run}
            >
              <Icon />
            </Button>
          </Hint>
        ))}
      </div>
      {notice}
      <div className="personal-page">
        <EditorContent
          editor={editor}
          className="personal-editor"
          data-dimmed={!!overlay || undefined}
          onKeyDown={(event) => {
            if (event.key !== "s" || !(event.metaKey || event.ctrlKey)) return;
            event.preventDefault();
            onSave();
          }}
        />
        {overlay && <div className="personal-overlay">{overlay}</div>}
      </div>
    </>
  );
}

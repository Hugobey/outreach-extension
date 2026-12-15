import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import { htmlToText } from "../lib/google.ts";
import { editorToStored, sanitizeMailHtml, storedToEditor } from "../lib/signature.ts";

export type MailEditorHandle = {
  insert: (text: string) => void;
  focus: () => void;
};

const FONTS: [string, string][] = [
  ["Arial, Helvetica, sans-serif", "Sans serif"],
  ["Georgia, serif", "Serif"],
  ["Verdana, Geneva, sans-serif", "Verdana"],
  ["Tahoma, Geneva, sans-serif", "Tahoma"],
  ["Trebuchet MS, sans-serif", "Trebuchet"],
  ["Courier New, monospace", "Mono"],
];

const SIZES = ["12px", "14px", "16px", "18px", "24px"];

function selectedHtml(): string {
  const selection = document.getSelection();
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return "";
  const box = document.createElement("div");
  box.append(selection.getRangeAt(0).cloneContents());
  return box.innerHTML;
}

/** Pasted text keeps the email's own font and color. Source formatting stays out. */
function pasteAsMailText(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\r\n|\r|\n/g, "<br>");
}

export const MailEditor = forwardRef<MailEditorHandle, {
  value: string;
  label: string;
  mode?: "message" | "signature";
  onInput?: (value: string) => void;
  onCommit?: (value: string) => void;
}>(function MailEditor({ value, label, mode = "message", onInput, onCommit }, forwarded) {
  const ref = useRef<HTMLDivElement>(null);
  const store = (html: string) => (mode === "signature" ? sanitizeMailHtml(html) : editorToStored(html));
  const read = () => store(ref.current?.innerHTML ?? "");

  useEffect(() => {
    const node = ref.current;
    if (!node || document.activeElement === node) return;
    const next = storedToEditor(value);
    if (node.innerHTML !== next) node.innerHTML = next;
  }, [value]);

  const apply = (command: string, argument?: string) => {
    ref.current?.focus();
    document.execCommand("styleWithCSS", false, "true");
    document.execCommand(command, false, argument);
    onInput?.(read());
  };

  const applySize = (px: string) => {
    ref.current?.focus();
    const inner = selectedHtml();
    document.execCommand("insertHTML", false, `<span style="font-size:${px}">${inner || "&#8203;"}</span>`);
    onInput?.(read());
  };

  const addLink = () => {
    const url = window.prompt("Link address", "https://");
    if (!url || !/^https?:\/\//i.test(url.trim())) return;
    apply("createLink", url.trim());
  };

  const addImage = (file: File | undefined) => {
    if (!file) return;
    if (!file.type.startsWith("image/") || file.size > 350_000) {
      window.alert("Use a PNG, JPEG, GIF, or WebP picture under 350 KB.");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const src = typeof reader.result === "string" ? reader.result : "";
      if (!src.startsWith("data:image/")) return;
      apply("insertImage", src);
    };
    reader.readAsDataURL(file);
  };

  useImperativeHandle(forwarded, () => ({
    focus: () => ref.current?.focus(),
    insert: (text: string) => {
      ref.current?.focus();
      document.execCommand("insertText", false, text);
      const next = read();
      onInput?.(next);
      onCommit?.(next);
    },
  }));

  return (
    <div className="mail-editor-wrap" data-editor={mode}>
      <div className="mail-toolbar" onMouseDown={(event) => {
        const target = event.target;
        if (target instanceof Element && target.closest("select, input, label")) return;
        event.preventDefault();
      }}>
        <select aria-label="Font" defaultValue="" onChange={(event) => { apply("fontName", event.target.value); event.target.value = ""; }}>
          <option value="" disabled>Font</option>
          {FONTS.map(([value, name]) => <option key={name} value={value}>{name}</option>)}
        </select>
        <select aria-label="Size" defaultValue="" onChange={(event) => { applySize(event.target.value); event.target.value = ""; }}>
          <option value="" disabled>Size</option>
          {SIZES.map((size) => <option key={size} value={size}>{size.replace("px", "")}</option>)}
        </select>
        <button type="button" aria-label="Bold" onClick={() => apply("bold")}>B</button>
        <button type="button" aria-label="Italic" onClick={() => apply("italic")}>I</button>
        <button type="button" aria-label="Underline" onClick={() => apply("underline")}>U</button>
        <label className="color-swatch" aria-label="Text color">
          <input type="color" defaultValue="#222222" onChange={(event) => apply("foreColor", event.target.value)} />
        </label>
        <button type="button" onClick={addLink}>Link</button>
        <label className="text-button">
          Picture
          <input type="file" accept="image/png,image/jpeg,image/gif,image/webp" hidden onChange={(event) => { addImage(event.target.files?.[0]); event.target.value = ""; }} />
        </label>
      </div>
      <div
        ref={ref}
        className="mail-editor"
        contentEditable
        role="textbox"
        aria-multiline="true"
        aria-label={label}
        onInput={() => onInput?.(read())}
        onBlur={() => onCommit?.(read())}
        onCopy={(event) => {
          if (mode !== "message") return;
          const selection = document.getSelection();
          const html = selectedHtml();
          if (!selection || !html || !ref.current?.contains(selection.anchorNode)) return;
          event.preventDefault();
          event.clipboardData.setData("text/plain", selection.toString());
          event.clipboardData.setData("text/html", sanitizeMailHtml(html));
        }}
        onPaste={(event) => {
          if (mode === "signature") {
            const html = event.clipboardData.getData("text/html");
            if (!html) return;
            event.preventDefault();
            document.execCommand("insertHTML", false, sanitizeMailHtml(html));
            onInput?.(read());
            return;
          }
          event.preventDefault();
          const text = event.clipboardData.getData("text/plain") || htmlToText(event.clipboardData.getData("text/html"));
          document.execCommand("insertHTML", false, pasteAsMailText(text));
          onInput?.(read());
        }}
      />
    </div>
  );
});

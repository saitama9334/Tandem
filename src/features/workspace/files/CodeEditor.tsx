import { useEffect, useRef } from 'react';
import { basicSetup } from 'codemirror';
import { Compartment, EditorState, Prec, type Extension } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { indentUnit } from '@codemirror/language';
import { indentWithTab } from '@codemirror/commands';
import { javascript } from '@codemirror/lang-javascript';
import { html } from '@codemirror/lang-html';
import { css } from '@codemirror/lang-css';
import { json } from '@codemirror/lang-json';
import { markdown } from '@codemirror/lang-markdown';
import { python } from '@codemirror/lang-python';
import { sql } from '@codemirror/lang-sql';
import { xml } from '@codemirror/lang-xml';
import { yCollab, yUndoManagerKeymap } from 'y-codemirror.next';
import type * as Y from 'yjs';
import type { Awareness } from 'y-protocols/awareness';

/**
 * CodeMirror 6 wrapper.
 *
 * The editor only shows text and reports changes. Saving, dirty state and
 * conflicts live in useWorkspaceFiles. Mount one editor per open file with a
 * React key, so switching files gives a fresh history and undo stack.
 *
 * When a collaborative session is attached, the editor text and remote
 * cursors/selections are bound to a Y.Text and Yjs awareness through
 * y-codemirror.next. Without a session it works exactly as before.
 */

function languageExtension(language: string): Extension {
  switch (language) {
    case 'TSX':
      return javascript({ typescript: true, jsx: true });
    case 'JSX':
      return javascript({ jsx: true });
    case 'TypeScript':
      return javascript({ typescript: true });
    case 'JavaScript':
      return javascript();
    case 'HTML':
      return html();
    case 'CSS':
      return css();
    case 'JSON':
      return json();
    case 'Markdown':
      return markdown();
    case 'Python':
      return python();
    case 'SQL':
      return sql();
    case 'XML':
      return xml();
    default:
      return [];
  }
}

export interface CodeEditorCollaboration {
  ytext: Y.Text;
  awareness: Awareness;
  undoManager?: Y.UndoManager;
}

interface CodeEditorProps {
  value: string;
  language: string;
  readOnly: boolean;
  label: string;
  collaboration?: CodeEditorCollaboration | null;
  onChange(value: string): void;
  onSave(): void;
}

export function CodeEditor({
  value,
  language,
  readOnly,
  label,
  collaboration,
  onChange,
  onSave,
}: CodeEditorProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const collabCompartmentRef = useRef(new Compartment());
  const appliedRef = useRef<{
    view: EditorView;
    binding: CodeEditorCollaboration;
  } | null>(null);
  const onChangeRef = useRef(onChange);
  const onSaveRef = useRef(onSave);
  onChangeRef.current = onChange;
  onSaveRef.current = onSave;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const state = EditorState.create({
      doc: value,
      extensions: [
        basicSetup,
        Prec.highest(
          keymap.of([
            {
              key: 'Mod-s',
              preventDefault: true,
              run: () => {
                onSaveRef.current();
                return true;
              },
            },
          ]),
        ),
        keymap.of([indentWithTab]),
        EditorState.tabSize.of(2),
        indentUnit.of('  '),
        EditorView.lineWrapping,
        EditorState.readOnly.of(readOnly),
        EditorView.editable.of(!readOnly),
        EditorView.contentAttributes.of({ 'aria-label': label, spellcheck: 'false', autocapitalize: 'off' }),
        languageExtension(language),
        collabCompartmentRef.current.of([]),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) onChangeRef.current(update.state.doc.toString());
        }),
      ],
    });

    const view = new EditorView({ state, parent: host });
    viewRef.current = view;
    return () => {
      viewRef.current = null;
      appliedRef.current = null;
      view.destroy();
    };
    // The parent remounts this component (key) when the file or language changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [language, readOnly, label]);

  // Attach or detach the Yjs binding on the current EditorView. This runs on
  // every render but does work only when the view or the binding identity
  // changed (for example after the main effect recreated the view).
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const compartment = collabCompartmentRef.current;
    const applied = appliedRef.current;

    if (!collaboration) {
      if (applied && applied.view === view) {
        view.dispatch({ effects: compartment.reconfigure([]) });
        appliedRef.current = null;
      }
      return;
    }

    if (applied && applied.view === view && applied.binding === collaboration) {
      return;
    }

    const { ytext, awareness, undoManager } = collaboration;
    const target = ytext.toString();
    if (view.state.doc.toString() !== target) {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: target } });
    }

    const extension: Extension = [
      yCollab(ytext, awareness, undoManager ? { undoManager } : undefined),
      Prec.highest(keymap.of(yUndoManagerKeymap)),
    ];
    view.dispatch({ effects: compartment.reconfigure(extension) });
    appliedRef.current = { view, binding: collaboration };
  });

  return <div className="fx__cm" ref={hostRef} />;
}

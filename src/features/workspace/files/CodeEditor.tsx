import { useEffect, useRef } from 'react';
import { basicSetup } from 'codemirror';
import { EditorState, Prec, type Extension } from '@codemirror/state';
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

/**
 * CodeMirror 6 wrapper.
 *
 * The editor only shows text and reports changes. Saving, dirty state and
 * conflicts live in useWorkspaceFiles. Mount one editor per open file with a
 * React key, so switching files gives a fresh history and undo stack.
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

interface CodeEditorProps {
  value: string;
  language: string;
  readOnly: boolean;
  label: string;
  onChange(value: string): void;
  onSave(): void;
}

export function CodeEditor({ value, language, readOnly, label, onChange, onSave }: CodeEditorProps) {
  const hostRef = useRef<HTMLDivElement>(null);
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
        EditorView.updateListener.of((update) => {
          if (update.docChanged) onChangeRef.current(update.state.doc.toString());
        }),
      ],
    });

    const view = new EditorView({ state, parent: host });
    return () => view.destroy();
    // The parent remounts this component (key) when the file or language changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [language, readOnly, label]);

  return <div className="fx__cm" ref={hostRef} />;
}

import { useEffect, useRef } from 'react';
import { EditorView, basicSetup } from 'codemirror';
import { Compartment, EditorState } from '@codemirror/state';
import { keymap, placeholder } from '@codemirror/view';
import { indentWithTab } from '@codemirror/commands';
import { javascript } from '@codemirror/lang-javascript';
import { python } from '@codemirror/lang-python';
import { cpp } from '@codemirror/lang-cpp';
import { java } from '@codemirror/lang-java';
import { oneDark } from '@codemirror/theme-one-dark';
import * as Y from 'yjs';
import { yCollab } from 'y-codemirror.next';

const languageExtension = {
  javascript: () => javascript(),
  python: () => python(),
  cpp: () => cpp(),
  java: () => java(),
};

/**
 * CodeMirror 6 bound to a shared Y.Text. y-codemirror.next renders remote cursors and
 * selections from Awareness, and gives a collaborative undo manager (you only undo your own edits).
 */
export default function CollabEditor({ provider, language, onRun }) {
  const host = useRef(null);
  const view = useRef(null);
  const langCompartment = useRef(new Compartment());
  const runRef = useRef(onRun);
  runRef.current = onRun;

  useEffect(() => {
    if (!provider) return undefined;
    const ytext = provider.doc.getText('code');
    const undoManager = new Y.UndoManager(ytext);

    view.current = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: ytext.toString(),
        extensions: [
          basicSetup,
          keymap.of([
            indentWithTab,
            { key: 'Mod-Enter', run: () => (runRef.current?.(), true) },
          ]),
          oneDark,
          placeholder('// Start typing — everyone in the room sees it live.  Ctrl/⌘ + Enter runs the code.'),
          langCompartment.current.of(languageExtension[language]?.() ?? []),
          yCollab(ytext, provider.awareness, { undoManager }),
        ],
      }),
    });

    return () => {
      view.current?.destroy();
      view.current = null;
      undoManager.destroy();
    };
    // The editor is created once per provider; language changes are applied below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [provider]);

  useEffect(() => {
    view.current?.dispatch({
      effects: langCompartment.current.reconfigure(languageExtension[language]?.() ?? []),
    });
  }, [language]);

  return <div ref={host} className="h-full overflow-hidden" />;
}

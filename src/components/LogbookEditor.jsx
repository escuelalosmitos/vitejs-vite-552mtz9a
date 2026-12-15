import { useEffect } from 'react';
import { EditorContent, useEditor, useEditorState } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { Bold, Italic, Underline, List, ListOrdered } from 'lucide-react';
import { editorLogbookContent, MAX_LOGBOOK_FORMAT_LENGTH, saveFormattedLogbook } from './logbookFormatting.js';

const controls = [
  { mark: 'bold', action: 'toggleBold', label: 'Negrita', Icon: Bold },
  { mark: 'italic', action: 'toggleItalic', label: 'Cursiva', Icon: Italic },
  { mark: 'underline', action: 'toggleUnderline', label: 'Subrayado', Icon: Underline },
  { mark: 'bulletList', action: 'toggleBulletList', label: 'Lista con viñetas', Icon: List },
  { mark: 'orderedList', action: 'toggleOrderedList', label: 'Lista numerada', Icon: ListOrdered },
];

const extensions = [StarterKit.configure({
  blockquote: false, code: false, codeBlock: false, heading: false, horizontalRule: false,
  link: false, strike: false, trailingNode: false,
})];

export default function LogbookEditor({ notes, notesFormat, onChange }) {
  const editor = useEditor({
    extensions,
    content: editorLogbookContent(notes, notesFormat),
    editorProps: { attributes: {
      'aria-label': 'Cuaderno de bitácora',
      'aria-multiline': 'true',
      role: 'textbox',
      class: 'class-logbook min-h-[100px] max-h-[60vh] overflow-y-auto p-4 focus:outline-none',
    } },
    enableInputRules: false,
    immediatelyRender: false,
    onUpdate: ({ editor }) => onChange(saveFormattedLogbook(editor.getJSON())),
  });
  const active = useEditorState({
    editor,
    selector: ({ editor: current }) => controls.map(({ mark }) => current?.isActive(mark) ?? false),
  });

  useEffect(() => {
    if (!editor) return;
    const saved = saveFormattedLogbook(editor.getJSON());
    if (saved.notes === notes && (saved.notesFormat === notesFormat || !notesFormat)) return;
    editor.commands.setContent(editorLogbookContent(notes, notesFormat), { emitUpdate: false });
  }, [editor, notes, notesFormat]);

  return <div className="rounded-xl border-2 border-amber-100 bg-[#fdfcf8] text-left text-sm font-medium text-slate-800 focus-within:border-amber-400">
    <div role="group" aria-label="Formato de la bitácora" className="flex flex-wrap gap-1 border-b border-amber-100 px-2 py-1">
      {controls.map(({ mark, action, label, Icon }, index) => <button
        key={mark} type="button" aria-label={label} title={label} aria-pressed={Boolean(active?.[index])}
        disabled={!editor} onMouseDown={event => event.preventDefault()} onClick={() => editor?.chain().focus()[action]().run()}
        className="flex min-h-11 min-w-11 items-center justify-center rounded-lg hover:bg-amber-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-amber-700 aria-pressed:bg-amber-200 disabled:opacity-50">
        <Icon className="h-4 w-4" aria-hidden="true" />
      </button>)}
    </div>
    <EditorContent editor={editor} />
    {notesFormat?.length > MAX_LOGBOOK_FORMAT_LENGTH && <p role="alert" className="px-4 pb-3 text-red-700">
      El contenido de la bitácora es demasiado largo. Reduce el texto o el formato antes de guardar.
    </p>}
  </div>;
}

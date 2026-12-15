import { createElement } from 'react';
import { readFormattedLogbook } from './logbookFormatting.js';

const elements = { paragraph: 'p', bulletList: 'ul', orderedList: 'ol', listItem: 'li', hardBreak: 'br' };
const marks = { bold: 'strong', italic: 'em', underline: 'u' };

function renderNode(node, index) {
  if (node.type === 'text') {
    return (node.marks || []).reduce((value, { type }) => createElement(marks[type], { key: index }, value), node.text);
  }
  const props = { key: index };
  if (node.type === 'orderedList' && node.attrs?.start) props.start = node.attrs.start;
  return createElement(elements[node.type], props, node.content?.map(renderNode));
}

export default function LogbookContent({ notes, notesFormat }) {
  const document = readFormattedLogbook(notes, notesFormat);
  return <div className="class-logbook rounded-xl border-2 border-amber-100 bg-[#fdfcf8] p-4 text-left text-sm font-medium text-slate-800">
    {document ? document.content.map(renderNode) : notes}
  </div>;
}

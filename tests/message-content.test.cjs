const { test } = require('node:test');
const assert = require('node:assert/strict');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const { MessageContent } = require('../.test-build/components/MessageContent');
const render = (content, role = 'assistant') =>
  renderToStaticMarkup(React.createElement(MessageContent, { content, role }));

const report = [
  'Reconstructed a mesh from your image with TRELLIS and converted it to an STL.',
  '', '- Watertight: no', '- Bodies: 44 in, 44 out', '- Faces: 196,214 in, 27,331 out',
  '', 'Watertight means closed edges; it does not establish printability. Wall thickness, self-intersections, supports, and slicer behavior still need checking.',
  '- Topology defects: 2266 boundary edges and 890 non-manifold edges.',
  '- Face winding is inconsistent.',
  '- Repairs applied: triage, body 1/24: orient, body 1/24: pymeshfix',
  '', 'The conditioning ladder refused a repair: still open. Inspect and repair the mesh before printing.',
].join('\n');

test('historical assistant reports remain available with repair and voxel warnings visible', () => {
  const html = render(report);
  assert.match(html, /STL created\. Automatic repair was incomplete\..*<details/);
  assert.match(html, /<summary[^>]*>Previous report<\/summary>/);
  assert.ok(html.includes(report));
  const voxel = [
    'Reconstructed a mesh from your image with TRELLIS and conditioned it for printing.',
    '', '- Watertight: yes', '- Bodies: 2 in, 1 out', '- Faces: 2,000 in, 1,000 out',
    '- Volume drift: 0.0431%', '- Repairs applied: voxel remesh', '',
    'The surface was rebuilt on a voxel grid. Fine detail may be lost and gaps bridged; watertight does not mean the shape was preserved.',
  ].join('\n');
  assert.match(render(voxel), /STL created\. The voxel rebuild may have removed detail or closed gaps\.<\/span><details/);
});

test('user text and ordinary assistant replies stay visible even when quoting a report', () => {
  for (const [text, role] of [[report, 'user'], ['Please explain this\n' + report], [report + '\nAdditional advice'],
    [report.replace('Face winding is inconsistent.', 'Face winding is inconsistent. Extra advice.')],
    ['STL created.'], ['My own message'], [report.split('\n').slice(0,5).join('\n')]]) {
    const html = render(text, role);
    assert.doesNotMatch(html, /<details/);
    assert.ok(html.includes(text));
  }
});

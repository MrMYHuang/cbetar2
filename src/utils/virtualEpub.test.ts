import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const requireFromHere = createRequire(import.meta.url);
let XmlDOMParser: typeof DOMParser;
try {
  XmlDOMParser = requireFromHere('@xmldom/xmldom').DOMParser;
} catch {
  XmlDOMParser = requireFromHere('epubjs-myh/node_modules/@xmldom/xmldom').DOMParser;
}
const EpubCFI = requireFromHere('epubjs-myh/lib/epubcfi.js').default;
const Packaging = requireFromHere('epubjs-myh/lib/packaging.js').default;
const Spine = requireFromHere('epubjs-myh/lib/spine.js').default;
const { buildVirtualEpub, transformRtlStyles } = requireFromHere('./virtualEpub.ts') as typeof import('./virtualEpub');

function getElementChildren(parent: Element): Element[] {
  const elements: Element[] = [];
  for (let i = 0; i < parent.childNodes.length; i++) {
    const node = parent.childNodes[i];
    if (node.nodeType === 1) {
      elements.push(node as Element);
    }
  }
  return elements;
}

function getElementByTag(parent: Element, tagName: string): Element | undefined {
  return getElementChildren(parent).find((el) => el.tagName === tagName || el.localName === tagName);
}

function legacyTransformRtlStyles(html: string): string {
  let out = html;
  out = out.replace(/(margin|border)-left/g, '$1-temp');
  out = out.replace(/(margin|border)-bottom/g, '$1-left');
  out = out.replace(/(margin|border)-right/g, '$1-bottom');
  out = out.replace(/(margin|border)-top/g, '$1-right');
  out = out.replace(/(margin|border)-temp/g, '$1-top');
  out = out.replace(/mulu/g, 'p');
  return out;
}

describe('buildVirtualEpub', () => {
  const originalDOMParser = (globalThis as { DOMParser?: typeof DOMParser }).DOMParser;

  before(() => {
    (globalThis as { DOMParser: typeof DOMParser }).DOMParser = XmlDOMParser;
  });

  after(() => {
    if (originalDOMParser === undefined) {
      delete (globalThis as { DOMParser?: typeof DOMParser }).DOMParser;
    } else {
      (globalThis as { DOMParser: typeof DOMParser }).DOMParser = originalDOMParser;
    }
  });

  it('produces an OPF with [metadata, manifest, spine] and spine [cover, toc, s1] for cfiBase /6/6[s1]', async () => {
    const { opfUrl, requestMethod } = buildVirtualEpub({
      title: '長阿含經 & <Test>',
      htmlBody: '<div id="outer"><div id="body"><p class="t">如是我聞</p></div></div>',
      css: 'body { color: black; }',
    });

    assert.equal(opfUrl, 'OEBPF/ebook.opf');

    for (const candidateUrl of [
      'OEBPF/ebook.opf',
      '/OEBPF/ebook.opf',
      'http://localhost:5173/catalog/juan/T0001/OEBPF/ebook.opf',
    ]) {
      const doc = await requestMethod(candidateUrl);
      assert.ok(doc && typeof doc === 'object' && 'documentElement' in doc, `Expected Document for ${candidateUrl}`);

      const pkg = (doc as Document).documentElement;
      assert.equal(pkg.localName, 'package');

      const pkgChildren = getElementChildren(pkg);
      assert.deepEqual(
        pkgChildren.map((el) => el.localName),
        ['metadata', 'manifest', 'spine']
      );
      const spineNodeIndex = pkgChildren.findIndex((el) => el.localName === 'spine');
      assert.equal(spineNodeIndex, 2);

      const metadata = pkgChildren[0];
      const titleEl = getElementByTag(metadata, 'title');
      assert.equal(titleEl?.textContent, '長阿含經 & <Test>');
      const identifierEl = getElementByTag(metadata, 'identifier');
      assert.equal(identifierEl?.textContent, '123-123456789');
      const metaEls = getElementChildren(metadata).filter((el) => el.localName === 'meta');
      const layoutMeta = metaEls.find((el) => el.getAttribute('property') === 'rendition:layout');
      assert.equal(layoutMeta?.textContent, 'reflowable');

      const manifest = pkgChildren[1];
      const manifestItems = getElementChildren(manifest).filter((el) => el.localName === 'item');
      assert.deepEqual(
        manifestItems.map((el) => ({ id: el.getAttribute('id'), href: el.getAttribute('href') })),
        [
          { id: 'cover', href: 'cover.xhtml' },
          { id: 'toc', href: 'content/toc.xhtml' },
          { id: 's1', href: 'content/s1.xhtml' },
        ]
      );
      assert.equal(manifestItems.some((el) => el.getAttribute('media-type') === 'application/x-dtbncx+xml'), false);
      assert.equal(manifestItems.some((el) => el.getAttribute('media-type') === 'text/css'), false);
      assert.equal(manifestItems.some((el) => el.getAttribute('id') === 'cover-image'), false);

      const spine = pkgChildren[2];
      assert.equal(spine.getAttribute('toc'), '');
      const itemrefs = getElementChildren(spine).filter((el) => el.localName === 'itemref');
      assert.deepEqual(
        itemrefs.map((el) => el.getAttribute('idref')),
        ['cover', 'toc', 's1']
      );
      assert.equal(itemrefs.findIndex((el) => el.getAttribute('idref') === 's1'), 2);
      // Verify EPUB CFI chapter component formula: /((spineNodeIndex+1)*2)/((itemIndex+1)*2)[idref]
      const cfiBase = `/${(spineNodeIndex + 1) * 2}/${(2 + 1) * 2}[${itemrefs[2].getAttribute('idref')}]`;
      assert.equal(cfiBase, '/6/6[s1]');
    }
  });

  it('returns { rawXhtml } for s1.xhtml matching exact epubcfi DOM structure and inline head tags', async () => {
    const htmlBody = '<div><div id="h"></div><div id="body"><p>header</p><p>meta</p><p><span class="t">如是我聞</span></p></div></div>';
    const css = 'body { font-size: 16px; }\n.lb { display: none; }';
    const { requestMethod } = buildVirtualEpub({
      title: 'Test Title',
      htmlBody,
      css,
    });

    for (const candidateUrl of [
      'OEBPF/content/s1.xhtml',
      '/OEBPF/content/s1.xhtml',
      'http://localhost:5173/catalog/juan/T0001/OEBPF/content/s1.xhtml',
    ]) {
      const result = await requestMethod(candidateUrl);
      assert.ok(result && typeof result === 'object' && 'rawXhtml' in result, `Expected rawXhtml object for ${candidateUrl}`);
      const { rawXhtml } = result as { rawXhtml: string };
      assert.equal(typeof rawXhtml, 'string');
      assert.ok(rawXhtml.includes(htmlBody));
      assert.ok(rawXhtml.includes(css));

      const doc = new XmlDOMParser().parseFromString(rawXhtml, 'text/xml');
      const htmlEl = doc.documentElement;
      assert.equal(htmlEl.localName, 'html');

      const htmlChildren = getElementChildren(htmlEl);
      assert.deepEqual(
        htmlChildren.map((el) => el.localName),
        ['head', 'body']
      );

      const headEl = htmlChildren[0];
      const headChildren = getElementChildren(headEl);
      const contentTypeMeta = headChildren.find(
        (el) => el.localName === 'meta' && el.getAttribute('http-equiv') === 'Content-Type'
      );
      assert.ok(contentTypeMeta, 'Expected Content-Type meta in <head>');
      assert.equal(contentTypeMeta.getAttribute('content'), 'text/html; charset=utf-8');

      const isPartOfMeta = headChildren.find(
        (el) => el.localName === 'meta' && el.getAttribute('name') === 'dc.relation.ispartof'
      );
      assert.ok(isPartOfMeta, 'Expected dc.relation.ispartof meta in <head>');
      assert.equal(isPartOfMeta.getAttribute('content'), '123-123456789');

      const styleEl = headChildren.find((el) => el.localName === 'style');
      assert.ok(styleEl, 'Expected inline <style> in <head>');
      assert.equal(styleEl.getAttribute('type'), 'text/css');
      assert.equal(styleEl.textContent, css);

      const bodyEl = htmlChildren[1];
      const bodyChildren = getElementChildren(bodyEl);
      assert.equal(bodyChildren.length, 2);
      assert.equal(bodyChildren[0].localName, 'div');
      assert.equal(bodyChildren[0].getAttribute('id'), 's1');
      assert.equal(bodyChildren[0].childNodes.length, 0);

      assert.equal(bodyChildren[1].localName, 'div');
      assert.equal(bodyChildren[1].textContent, `\n${htmlBody.replace(/<[^>]+>/g, '')}\n`);
      // Verify /4 (body) -> /4 (content div) -> /2 (first element of htmlBody)
      const firstContentEl = getElementChildren(bodyChildren[1])[0];
      assert.equal(firstContentEl.localName, 'div');
      const bodyRefEl = getElementChildren(firstContentEl)[1];
      assert.equal(bodyRefEl.getAttribute('id'), 'body');
    }
  });

  it('uses custom id in OPF identifier and s1.xhtml dc.relation.ispartof meta', async () => {
    const customId = 'custom-id-42&a';
    const { requestMethod } = buildVirtualEpub({
      title: 'Title',
      htmlBody: '<div>ok</div>',
      css: '',
      id: customId,
    });

    const opfDoc = (await requestMethod('OEBPF/ebook.opf')) as Document;
    const metadata = getElementChildren(opfDoc.documentElement)[0];
    assert.equal(getElementByTag(metadata, 'identifier')?.textContent, customId);

    const { rawXhtml } = (await requestMethod('OEBPF/content/s1.xhtml')) as { rawXhtml: string };
    const xhtmlDoc = new XmlDOMParser().parseFromString(rawXhtml, 'text/xml');
    const headEl = getElementChildren(xhtmlDoc.documentElement)[0];
    const meta = getElementChildren(headEl).find(
      (el) => el.localName === 'meta' && el.getAttribute('name') === 'dc.relation.ispartof'
    );
    assert.equal(meta?.getAttribute('content'), customId);
  });

  it('rejects requests for display-options.xml and unknown resources', async () => {
    const { requestMethod } = buildVirtualEpub({
      title: 'Title',
      htmlBody: '<div>ok</div>',
      css: '',
    });

    await assert.rejects(() => requestMethod('META-INF/com.apple.ibooks.display-options.xml'));
    await assert.rejects(() => requestMethod('http://localhost:5173/META-INF/com.apple.ibooks.display-options.xml'));
    await assert.rejects(() => requestMethod('OEBPF/content/missing.xhtml'));
  });

  it('integrates with epubjs-myh Packaging, Spine, and Section.render rawXhtml fast path', async () => {
    const htmlBody = '<div><div id="body"><p class="t">如是我聞</p></div></div>';
    const css = 'body { color: #111; }';
    const { opfUrl, requestMethod } = buildVirtualEpub({
      title: '金剛般若波羅蜜經',
      htmlBody,
      css,
    });

    const opfDoc = (await requestMethod(opfUrl)) as Document;
    const packaging = new Packaging(opfDoc);
    assert.equal(packaging.spineNodeIndex, 2);
    assert.equal(packaging.metadata.layout, 'reflowable');
    assert.equal(packaging.navPath, false);
    assert.equal(packaging.ncxPath, false);
    assert.equal(packaging.coverPath, false);

    const spine = new Spine();
    const resolve = (href: string) => `http://localhost:5173/catalog/juan/T0001/OEBPF/${href}`;
    spine.unpack(packaging, resolve, resolve);

    const section = spine.get(2);
    assert.ok(section);
    assert.equal(section.cfiBase, '/6/6[s1]');
    assert.equal(spine.get('epubcfi(/6/6[s1]!/4/4/2/6[body]/6,/1:0,/1:1)'), section);
    assert.equal(spine.get('epubcfi(/6/6[s1]!/4/4/2/4[body]/6/2,/1:0,/1:1)'), section);

    const rendered = await section.render(requestMethod);
    assert.equal(typeof rendered, 'string');
    assert.ok(rendered.includes(htmlBody));
    assert.ok(rendered.includes(css));
    assert.equal(section.document, undefined);
  });

  it('strips empty lines to match nodepub section output', async () => {
    const htmlBody = '<div>\n\n<div id="body">\n\n<p>如是我聞</p>\n\n</div>\n</div>\n';
    const { requestMethod } = buildVirtualEpub({
      title: 'Empty Line Test',
      htmlBody,
      css: '',
    });

    const { rawXhtml } = (await requestMethod('OEBPF/content/s1.xhtml')) as { rawXhtml: string };
    assert.ok(rawXhtml.includes('    <div>\n<div>\n<div id="body">\n<p>如是我聞</p>\n</div>\n</div>\n</div>'));
  });

  it('resolves Online epubcfi(/6/6[s1]!/4/4/2/6[body]/6,/1:0,/1:1) via EpubCFI.toRange(doc)', async () => {
    const htmlBody = '<div><div>meta1</div><div>meta2</div><div id="body"><div></div><div></div><p>No. 1 長阿含經</p></div></div>';
    const { requestMethod } = buildVirtualEpub({
      title: 'Online CFI Test',
      htmlBody,
      css: '',
    });

    const { rawXhtml } = (await requestMethod('OEBPF/content/s1.xhtml')) as { rawXhtml: string };
    const doc = new XmlDOMParser().parseFromString(rawXhtml, 'text/xml');
    const cfi = new EpubCFI('epubcfi(/6/6[s1]!/4/4/2/6[body]/6,/1:0,/1:1)');
    const range = cfi.toRange(doc);

    assert.ok(range, 'Expected non-null range for Online CFI');
    assert.equal(range.startContainer.nodeType, 3);
    assert.equal(range.startContainer.nodeValue, 'No. 1 長阿含經');
    assert.equal(range.startOffset, 0);
    assert.equal(range.endContainer, range.startContainer);
    assert.equal(range.endOffset, 1);
    assert.equal(range.startContainer.nodeValue.slice(range.startOffset, range.endOffset), 'N');
  });

  it('resolves Offline epubcfi(/6/6[s1]!/4/4/2/4[body]/6/2,/1:0,/1:1) via EpubCFI.toRange(doc)', async () => {
    const htmlBody = '<div><div>meta</div><div id="body"><div></div><div></div><div><span class="t">No. 1 長阿含經</span></div></div></div>';
    const { requestMethod } = buildVirtualEpub({
      title: 'Offline CFI Test',
      htmlBody,
      css: '',
    });

    const { rawXhtml } = (await requestMethod('OEBPF/content/s1.xhtml')) as { rawXhtml: string };
    const doc = new XmlDOMParser().parseFromString(rawXhtml, 'text/xml');
    const cfi = new EpubCFI('epubcfi(/6/6[s1]!/4/4/2/4[body]/6/2,/1:0,/1:1)');
    const range = cfi.toRange(doc);

    assert.ok(range, 'Expected non-null range for Offline CFI');
    assert.equal(range.startContainer.nodeType, 3);
    assert.equal(range.startContainer.nodeValue, 'No. 1 長阿含經');
    assert.equal(range.startOffset, 0);
    assert.equal(range.endContainer, range.startContainer);
    assert.equal(range.endOffset, 1);
    assert.equal(range.startContainer.nodeValue.slice(range.startOffset, range.endOffset), 'N');
  });
});

describe('transformRtlStyles', () => {
  it('matches legacy 5-pass margin/border rotation and mulu->p replacement byte-for-byte', () => {
    const samples = [
      '',
      '<div style="margin-left:1em;margin-bottom:2em;margin-right:3em;margin-top:4em;"></div>',
      '<div style="border-left:1px;border-bottom:2px;border-right:3px;border-top:4px;"></div>',
      '<mulu level="1" type="品">序品</mulu><p style="margin-left:2em;border-top:1px solid;">text</p>',
      '<div class="plain" style="padding-left:1em;color:red;">無變更</div>',
      '<span style="margin-left:1px;margin-top:2px;border-bottom:3px;border-right:4px">mulu mulu</span>',
    ];

    for (const sample of samples) {
      assert.equal(transformRtlStyles(sample), legacyTransformRtlStyles(sample));
    }
  });
});

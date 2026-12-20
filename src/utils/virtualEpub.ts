const RTL_PROP_MAP: Record<string, string> = {
  left: 'top',
  bottom: 'left',
  right: 'bottom',
  top: 'right',
};

const DEFAULT_BOOK_ID = '123-123456789';
const OPF_URL = 'OEBPF/ebook.opf';
const SECTION_PATH = 'OEBPF/content/s1.xhtml';

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function matchesVirtualPath(url: string, targetPath: string): boolean {
  const cleanUrl = url.split(/[?#]/, 1)[0];
  return cleanUrl === targetPath || cleanUrl.endsWith(`/${targetPath}`);
}

/**
 * Single-pass RTL vertical layout CSS property rotation (left->top, bottom->left,
 * right->bottom, top->right) and `<mulu>` -> `<p>` tag rewrite.
 */
export function transformRtlStyles(html: string): string {
  return html.replace(/(margin|border)-(left|bottom|right|top)|mulu/g, (_match, prop, dir) =>
    prop ? `${prop}-${RTL_PROP_MAP[dir]}` : 'p'
  );
}

/**
 * Builds an in-memory virtual EPUB (OPF + single XHTML section with inline CSS)
 * that preserves nodepub's exact spine and body DOM child indices for epubcfi
 * bookmark compatibility.
 */
export function buildVirtualEpub(params: {
  title: string;
  htmlBody: string;
  css: string;
  id?: string;
}): {
  opfUrl: string;
  requestMethod: (url: string) => Promise<Document | { rawXhtml: string } | string>;
} {
  const { title, htmlBody, css, id = DEFAULT_BOOK_ID } = params;
  const escapedTitle = escapeXml(title);
  const escapedId = escapeXml(id);

  const opfXml = [
    "<?xml version='1.0' encoding='utf-8'?>",
    "<package xmlns='http://www.idpf.org/2007/opf' version='2.0' unique-identifier='BookId'>",
    "  <metadata xmlns:dc='http://purl.org/dc/elements/1.1/' xmlns:opf='http://www.idpf.org/2007/opf'>",
    `    <dc:title>${escapedTitle}</dc:title>`,
    `    <dc:identifier id='BookId' opf:scheme='URI'>${escapedId}</dc:identifier>`,
    '    <dc:language>en</dc:language>',
    "    <meta property='rendition:layout'>reflowable</meta>",
    '  </metadata>',
    '  <manifest>',
    "    <item id='cover' media-type='application/xhtml+xml' href='cover.xhtml'/>",
    "    <item id='toc' media-type='application/xhtml+xml' href='content/toc.xhtml'/>",
    "    <item id='s1' media-type='application/xhtml+xml' href='content/s1.xhtml'/>",
    '  </manifest>',
    '  <spine>',
    "    <itemref idref='cover' linear='yes'/>",
    "    <itemref idref='toc'/>",
    "    <itemref idref='s1'/>",
    '  </spine>',
    '</package>',
  ].join('\n');

  // Strip empty lines to match nodepub's section HTML emitter.
  const normalizedBody = htmlBody
    .split('\n')
    .filter((line) => line.length > 0)
    .join('\n');

  const s1Xhtml = [
    "<html xmlns='http://www.w3.org/1999/xhtml'>",
    "  <head profile='http://dublincore.org/documents/dcmi-terms/'>",
    "    <meta http-equiv='Content-Type' content='text/html; charset=utf-8' />",
    `    <title>${escapedTitle}</title>`,
    `    <meta name='dc.relation.ispartof' content='${escapedId}' />`,
    `    <style type='text/css'>${css}</style>`,
    '  </head>',
    '  <body>',
    "    <div id='s1'></div>",
    '    <div>',
    ...(normalizedBody ? [normalizedBody] : []),
    '</div>',
    '  </body>',
    '</html>',
  ].join('\n');

  const requestMethod = (url: string): Promise<Document | { rawXhtml: string } | string> => {
    if (matchesVirtualPath(url, OPF_URL)) {
      const opfDoc = new DOMParser().parseFromString(opfXml, 'text/xml');
      return Promise.resolve(opfDoc);
    }
    if (matchesVirtualPath(url, SECTION_PATH)) {
      return Promise.resolve({ rawXhtml: s1Xhtml });
    }
    return Promise.reject(new Error(`Virtual EPUB resource not found: ${url}`));
  };

  return { opfUrl: OPF_URL, requestMethod };
}

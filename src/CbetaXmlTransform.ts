const TEI_NS = 'http://www.tei-c.org/ns/1.0';
const CB_NS = 'http://www.cbeta.org/ns/1.0';
const XML_NS = 'http://www.w3.org/XML/1998/namespace';
const XHTML_NS = 'http://www.w3.org/1999/xhtml';

const SPACES_50 = '　'.repeat(50);

function normalizeXmlSpace(str: string): string {
    return str.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, '').replace(/[ \t\r\n]+/g, ' ');
}

function getAttr(el: Element, name: string): string {
    return el.getAttribute(name) || '';
}

function hasNsAttr(el: Element, ns: string, localName: string, qName: string): boolean {
    return (typeof el.hasAttributeNS === 'function' && el.hasAttributeNS(ns, localName)) || el.hasAttribute(qName);
}

function getNsAttr(el: Element, ns: string, localName: string, qName: string): string {
    if (typeof el.hasAttributeNS === 'function' && el.hasAttributeNS(ns, localName)) {
        return el.getAttributeNS(ns, localName) || '';
    }
    return el.getAttribute(qName) || '';
}

function isElement(node: Node, ns: string, localName: string): node is Element {
    return node.nodeType === 1 && (node as Element).namespaceURI === ns && (node as Element).localName === localName;
}

function findDirectChildElement(parent: Node | null | undefined, ns: string, localName: string): Element | null {
    if (!parent) {
        return null;
    }
    for (let i = 0; i < parent.childNodes.length; i++) {
        const child = parent.childNodes[i];
        if (isElement(child, ns, localName)) {
            return child;
        }
    }
    return null;
}

function hasAncestorElement(node: Node, ns: string, localName: string): boolean {
    let curr = node.parentNode;
    while (curr) {
        if (isElement(curr, ns, localName)) {
            return true;
        }
        curr = curr.parentNode;
    }
    return false;
}

function hasChildElement(el: Element): boolean {
    for (let i = 0; i < el.childNodes.length; i++) {
        if (el.childNodes[i].nodeType === 1) {
            return true;
        }
    }
    return false;
}

/**
 * Replaces nav_fix.xsl: wraps the first top-level <span> and <ol> inside /html/body/nav
 * into a <li>, followed by the remaining direct <li> children, without whitespace text nodes
 * directly under <nav>.
 */
export function transformBuleiNav(doc: Document): Document {
    const navList = doc.getElementsByTagName('nav');
    const nav = navList.length > 0 ? navList[0] : null;
    if (!nav) {
        return doc;
    }

    const catalog1Nodes: Element[] = [];
    const remainingLiNodes: Element[] = [];
    for (let i = 0; i < nav.childNodes.length; i++) {
        const child = nav.childNodes[i];
        if (child.nodeType === 1) {
            const el = child as Element;
            const localName = el.localName || el.tagName;
            if (localName === 'span' || localName === 'ol') {
                catalog1Nodes.push(el);
            } else if (localName === 'li') {
                remainingLiNodes.push(el);
            }
        }
    }

    const newNav = doc.createElement('nav');
    if (catalog1Nodes.length > 0) {
        const firstLi = doc.createElement('li');
        for (let i = 0; i < catalog1Nodes.length; i++) {
            firstLi.appendChild(catalog1Nodes[i]);
        }
        newNav.appendChild(firstLi);
    }
    for (let i = 0; i < remainingLiNodes.length; i++) {
        newNav.appendChild(remainingLiNodes[i]);
    }

    nav.parentNode?.replaceChild(newNav, nav);
    return doc;
}

/**
 * Replaces tei.xsl: transforms a CBETA TEI P5b XML Document into an XHTML Document
 * matching the structure expected by CbetaOfflineDb.elementTPostprocessing and EPubView.
 */
export function transformTeiXml(xmlDoc: Document): Document {
    const outDoc = xmlDoc.implementation.createDocument(XHTML_NS, 'html', null);
    const htmlEl = outDoc.documentElement;

    const createEl = (tag: string) => outDoc.createElementNS(XHTML_NS, tag);

    const headEl = createEl('head');
    const metaEl = createEl('meta');
    metaEl.setAttribute('http-equiv', 'Content-Type');
    metaEl.setAttribute('content', 'text/html; charset=utf-8');
    headEl.appendChild(metaEl);
    htmlEl.appendChild(headEl);

    const bodyEl = createEl('body');
    const bodyDiv = createEl('div');
    bodyDiv.setAttribute('id', 'body');
    bodyDiv.setAttribute('data-punc', 'CBETA');
    bodyEl.appendChild(bodyDiv);
    htmlEl.appendChild(bodyEl);

    const teiRoot = xmlDoc.documentElement;
    if (!teiRoot || !isElement(teiRoot, TEI_NS, 'TEI')) {
        return outDoc;
    }

    const teiId = getNsAttr(teiRoot, XML_NS, 'id', 'xml:id');

    // /tei:TEI/tei:teiHeader/tei:fileDesc/tei:publicationStmt/tei:idno/tei:idno[@type='canon']/text()
    let bookId = '';
    const teiHeader = findDirectChildElement(teiRoot, TEI_NS, 'teiHeader');
    const fileDesc = findDirectChildElement(teiHeader, TEI_NS, 'fileDesc');
    const publicationStmt = findDirectChildElement(fileDesc, TEI_NS, 'publicationStmt');
    if (publicationStmt) {
        for (let i = 0; i < publicationStmt.childNodes.length && !bookId; i++) {
            const idnoOuter = publicationStmt.childNodes[i];
            if (isElement(idnoOuter, TEI_NS, 'idno')) {
                for (let j = 0; j < idnoOuter.childNodes.length; j++) {
                    const idnoInner = idnoOuter.childNodes[j];
                    if (isElement(idnoInner, TEI_NS, 'idno') && idnoInner.getAttribute('type') === 'canon') {
                        bookId = idnoInner.textContent || '';
                        break;
                    }
                }
            }
        }
    }

    const applyChildren = (srcNode: Node, destParent: Node) => {
        for (let i = 0; i < srcNode.childNodes.length; i++) {
            transformNode(srcNode.childNodes[i], destParent);
        }
    };

    const transformNode = (node: Node, destParent: Node) => {
        // Text node: <span class="t"><xsl:value-of select="normalize-space()" /></span>
        if (node.nodeType === 3) {
            const span = createEl('span');
            span.setAttribute('class', 't');
            span.textContent = normalizeXmlSpace(node.nodeValue || '');
            destParent.appendChild(span);
            return;
        }

        // Ignore non-element nodes (comments, processing instructions, etc.)
        if (node.nodeType !== 1) {
            return;
        }

        const el = node as Element;
        const ns = el.namespaceURI;
        const local = el.localName;

        if (ns === TEI_NS) {
            switch (local) {
                case 'teiHeader':
                    if (el.parentNode === teiRoot) {
                        return;
                    }
                    break;

                case 'back':
                    if (el.parentNode && isElement(el.parentNode, TEI_NS, 'text') && el.parentNode.parentNode === teiRoot) {
                        return;
                    }
                    break;

                case 'anchor': {
                    const xmlId = getNsAttr(el, XML_NS, 'id', 'xml:id');
                    if (xmlId.substring(0, 2) === 'fx') {
                        const span = createEl('span');
                        span.setAttribute('class', 'note_star');
                        span.textContent = '[＊]';
                        destParent.appendChild(span);
                        return;
                    }
                    if (el.getAttribute('type') === 'circle') {
                        destParent.appendChild(outDoc.createTextNode('◎'));
                        return;
                    }
                    break;
                }

                case 'lem': {
                    const span = createEl('span');
                    applyChildren(el, span);
                    destParent.appendChild(span);
                    return;
                }

                case 'byline': {
                    const p = createEl('p');
                    p.setAttribute('class', `${getAttr(el, 'byline')}${getAttr(el, 'rend')}`);
                    applyChildren(el, p);
                    p.appendChild(outDoc.createTextNode('\r\n'));
                    destParent.appendChild(p);
                    return;
                }

                case 'figDesc': {
                    const span = createEl('span');
                    span.setAttribute('class', 'figdesc');
                    span.appendChild(outDoc.createTextNode('（'));
                    applyChildren(el, span);
                    span.appendChild(outDoc.createTextNode('）'));
                    destParent.appendChild(span);
                    return;
                }

                case 'foreign': {
                    const hasCbPlace = hasNsAttr(el, CB_NS, 'place', 'cb:place');
                    if (!hasCbPlace || getNsAttr(el, CB_NS, 'place', 'cb:place') !== 'foot') {
                        const span = createEl('span');
                        span.setAttribute('class', 'foreign');
                        applyChildren(el, span);
                        destParent.appendChild(span);
                    }
                    return;
                }

                case 'form': {
                    const p = createEl('p');
                    p.setAttribute('data-tagname', 'p');
                    applyChildren(el, p);
                    destParent.appendChild(p);
                    return;
                }

                case 'formula': {
                    const span = createEl('span');
                    applyChildren(el, span);
                    destParent.appendChild(span);
                    return;
                }

                case 'hi': {
                    const span = createEl('span');
                    span.setAttribute('style', getAttr(el, 'style'));
                    applyChildren(el, span);
                    destParent.appendChild(span);
                    return;
                }

                case 'g': {
                    const g = createEl('g');
                    g.setAttribute('ref', getAttr(el, 'ref'));
                    destParent.appendChild(g);
                    return;
                }

                case 'graphic': {
                    if (el.hasAttribute('url')) {
                        const img = createEl('img');
                        img.setAttribute('src', getAttr(el, 'url'));
                        destParent.appendChild(img);
                    }
                    return;
                }

                case 'item': {
                    const li = createEl('li');
                    li.setAttribute('data-tagname', 'li');
                    const span = createEl('span');
                    span.setAttribute('style', `${getAttr(el, 'rend')};${getAttr(el, 'style')}`);
                    if (el.hasAttribute('n')) {
                        span.appendChild(outDoc.createTextNode(getAttr(el, 'n')));
                    }
                    applyChildren(el, span);
                    li.appendChild(span);
                    destParent.appendChild(li);
                    return;
                }

                case 'head': {
                    const p = createEl('p');
                    p.setAttribute('class', 'head');
                    applyChildren(el, p);
                    destParent.appendChild(p);
                    return;
                }

                case 'l': {
                    const div = createEl('div');
                    div.setAttribute('class', 'lg-row');
                    applyChildren(el, div);
                    destParent.appendChild(div);
                    return;
                }

                case 'lb': {
                    if (el.getAttribute('type') === 'old') {
                        return;
                    }
                    if (el.hasAttribute('ed') && el.getAttribute('ed') !== bookId) {
                        return;
                    }
                    const nVal = getAttr(el, 'n');
                    const span = createEl('span');
                    span.setAttribute('class', 'lb');
                    span.setAttribute('id', `${teiId}_p${nVal}`);
                    span.setAttribute('l', nVal);
                    destParent.appendChild(span);
                    applyChildren(el, destParent);
                    return;
                }

                case 'list': {
                    const ul = createEl('ul');
                    ul.setAttribute('class', getAttr(el, 'rend'));
                    const items = el.getElementsByTagNameNS(TEI_NS, 'item');
                    let hasItemN = false;
                    for (let i = 0; i < items.length; i++) {
                        if (items[i].hasAttribute('n')) {
                            hasItemN = true;
                            break;
                        }
                    }
                    if (hasItemN) {
                        ul.setAttribute('style', 'list-style-type:none;margin-left:0;padding-left:0');
                    }
                    applyChildren(el, ul);
                    destParent.appendChild(ul);
                    return;
                }

                case 'note': {
                    if (el.hasAttribute('place')) {
                        const place = el.getAttribute('place');
                        if (place === 'interlinear') {
                            const span = createEl('span');
                            span.setAttribute('class', 'interlinear');
                            applyChildren(el, span);
                            destParent.appendChild(span);
                        } else if (place === 'inline' || place === 'inline2') {
                            const span = createEl('span');
                            span.setAttribute('class', 'doube-line-note');
                            applyChildren(el, span);
                            destParent.appendChild(span);
                        }
                    }
                    return;
                }

                case 'p': {
                    const p = createEl('p');
                    if (hasNsAttr(el, XML_NS, 'id', 'xml:id')) {
                        p.setAttribute('id', getNsAttr(el, XML_NS, 'id', 'xml:id'));
                    }
                    applyChildren(el, p);
                    destParent.appendChild(p);
                    return;
                }

                case 't': {
                    if (el.hasAttribute('place') && getAttr(el, 'place').indexOf('foot') !== -1) {
                        return;
                    }
                    if (hasAncestorElement(el, TEI_NS, 'tt')) {
                        applyChildren(el, destParent);
                    } else {
                        const span = createEl('span');
                        span.setAttribute('style', getAttr(el, 'style'));
                        applyChildren(el, span);
                        destParent.appendChild(span);
                    }
                    return;
                }

                case 'pb': {
                    applyChildren(el, destParent);
                    return;
                }

                case 'rdg': {
                    return;
                }

                case 'table': {
                    const div = createEl('div');
                    div.setAttribute('class', `${getAttr(el, 'rend')}; bip-table`);
                    div.setAttribute('style', getAttr(el, 'style'));
                    applyChildren(el, div);
                    destParent.appendChild(div);
                    return;
                }

                case 'row': {
                    const div = createEl('div');
                    div.setAttribute('class', 'bip-table-row');
                    applyChildren(el, div);
                    destParent.appendChild(div);
                    return;
                }

                case 'cell': {
                    const div = createEl('div');
                    div.setAttribute('class', `${getAttr(el, 'rend')}; bip-table-cell`);
                    div.setAttribute('style', getAttr(el, 'style'));
                    div.setAttribute('rowspan', getAttr(el, 'rows'));
                    div.setAttribute('colspan', getAttr(el, 'cols'));
                    applyChildren(el, div);
                    destParent.appendChild(div);
                    return;
                }

                case 'seg': {
                    const span = createEl('span');
                    span.setAttribute('style', `${getAttr(el, 'rend')};${getAttr(el, 'style')}`);
                    applyChildren(el, span);
                    destParent.appendChild(span);
                    return;
                }

                case 'space': {
                    if (el.getAttribute('unit') === 'chars') {
                        const qty = Math.max(0, Math.floor(Number(el.getAttribute('quantity') || '0')));
                        if (qty > 0) {
                            destParent.appendChild(outDoc.createTextNode(SPACES_50.slice(0, qty)));
                        }
                    }
                    return;
                }

                case 'trailer': {
                    const p = createEl('p');
                    p.setAttribute('data-tagname', 'p');
                    applyChildren(el, p);
                    destParent.appendChild(p);
                    return;
                }

                case 'unclear': {
                    const span = createEl('span');
                    const cert = el.getAttribute('cert');
                    switch (cert) {
                        case 'high':
                            span.setAttribute('class', 'guess1');
                            span.setAttribute('title', '本字為推測字，信心程度：高');
                            break;
                        case 'above_medium':
                            span.setAttribute('class', 'guess2');
                            span.setAttribute('title', '本字為推測字，信心程度：中高');
                            break;
                        case 'medium':
                            span.setAttribute('class', 'guess3');
                            span.setAttribute('title', '本字為推測字，信心程度：中');
                            break;
                        case 'low':
                            span.setAttribute('class', 'guess4');
                            span.setAttribute('title', '本字為推測字，信心程度：低');
                            break;
                        default:
                            span.setAttribute('title', '未知的文字');
                            break;
                    }
                    if (hasChildElement(el)) {
                        applyChildren(el, span);
                    } else {
                        span.appendChild(outDoc.createTextNode('▆'));
                    }
                    destParent.appendChild(span);
                    return;
                }
            }
        } else if (ns === CB_NS) {
            switch (local) {
                case 'div': {
                    if (el.hasAttribute('type') || el.hasAttribute('rend')) {
                        const div = createEl('div');
                        div.setAttribute('class', `${getAttr(el, 'type')} ${getAttr(el, 'rend')}`);
                        applyChildren(el, div);
                        destParent.appendChild(div);
                    } else {
                        applyChildren(el, destParent);
                    }
                    return;
                }

                case 'docNumber': {
                    const p = createEl('p');
                    p.setAttribute('class', 'juannum');
                    p.setAttribute('data-tagname', 'p');
                    applyChildren(el, p);
                    destParent.appendChild(p);
                    return;
                }

                case 'juan': {
                    const p = createEl('p');
                    p.setAttribute('class', 'juan');
                    applyChildren(el, p);
                    destParent.appendChild(p);
                    return;
                }

                case 'mulu': {
                    return;
                }

                case 'sg': {
                    destParent.appendChild(outDoc.createTextNode('('));
                    applyChildren(el, destParent);
                    destParent.appendChild(outDoc.createTextNode(')'));
                    return;
                }

                case 'tt': {
                    applyChildren(el, destParent);
                    return;
                }

                case 't': {
                    if (getNsAttr(el, XML_NS, 'lang', 'xml:lang') === 'zh-Hant') {
                        applyChildren(el, destParent);
                    }
                    return;
                }
            }
        }

        // Default XSLT built-in rule for unmatched elements: recurse into children.
        applyChildren(el, destParent);
    };

    // <xsl:apply-templates select="/tei:TEI/tei:text" />
    for (let i = 0; i < teiRoot.childNodes.length; i++) {
        const child = teiRoot.childNodes[i];
        if (isElement(child, TEI_NS, 'text')) {
            transformNode(child, bodyDiv);
        }
    }

    return outDoc;
}

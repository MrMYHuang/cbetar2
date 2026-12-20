import Globals from "./Globals";
import { Work } from './models/Work';
import { Bookmark } from './models/Bookmark';
import { fetchJuan as fetchJuanFromOfflineDb } from './CbetaOfflineDb';
import IndexedDbFuncs, { juanCacheStore } from "./IndexedDbFuncs";
import { CbetaDbMode } from "./models/Settings";
import { JuanCache, JuanCacheEntry, JuanCacheLruIndex } from "./utils/juanCache";

const onlineJuanCache = new JuanCache<Work>({
  persistence: {
    get: async (key: string) => {
      try {
        return await IndexedDbFuncs.getFile<JuanCacheEntry<Work> | JuanCacheLruIndex>(key, juanCacheStore);
      } catch {
        return null;
      }
    },
    set: (key: string, entry: JuanCacheEntry<Work> | JuanCacheLruIndex) =>
      IndexedDbFuncs.saveFile(key, entry, juanCacheStore),
    delete: (key: string) => IndexedDbFuncs.removeFile(key, juanCacheStore),
    getAllKeys: async () => (await IndexedDbFuncs.getAllKeys(juanCacheStore)).map(String),
  },
});

function findBookmark(work: string, fileName: string): Bookmark | undefined {
  const settingsStr = localStorage.getItem(Globals.storeFile);
  if (!settingsStr) {
    return undefined;
  }
  const bookmarks: Array<Bookmark> = (JSON.parse(settingsStr) as any).settings.bookmarks;
  return bookmarks.find((b) => b.fileName === fileName || b.uuid === work);
}

// Convert HTML to XML, because ePub requires XHTML.
// Bad structured HTML will cause DOMParser parse error on some browsers!
function normalizeHtmlToXhtml(rawHtml: string): string {
  const doc = document.implementation.createHTMLDocument('');
  doc.body.innerHTML = rawHtml;
  let htmlStr = new XMLSerializer().serializeToString(doc.body);
  // Remove body tag.
  htmlStr = htmlStr.replace('<body', '<div');
  htmlStr = htmlStr.replace('/body>', '/div>');
  return htmlStr;
}

// Fetch juan or HTML file.
export default async function fetchJuan(work: string, juan: string, htmlFile: string | null, update: boolean = false, cbetaOfflineDbMode: CbetaDbMode = CbetaDbMode.Online) {
  const fileName = htmlFile || Globals.getFileName(work, juan);

  if (!htmlFile && cbetaOfflineDbMode === CbetaDbMode.Online) {
    return onlineJuanCache.fetch(fileName, {
      update,
      readBookmarkCache: async () => {
        const bookmark = findBookmark(work, fileName);
        if (!bookmark || !bookmark.work) {
          return null;
        }
        try {
          const cachedHtml = await IndexedDbFuncs.getFile<string>(fileName);
          if (cachedHtml !== null && cachedHtml !== undefined) {
            return { htmlStr: cachedHtml, workInfo: bookmark.work };
          }
        } catch {
          // Ignore file not found.
        }
        return null;
      },
      fetcher: async () => {
        const res = await Globals.axiosInstance.get(`/juans?edition=CBETA&work_info=1&work=${work}&juan=${juan}`, {
          responseType: 'arraybuffer',
        });
        const data = JSON.parse(new TextDecoder().decode(res.data));
        return {
          htmlStr: normalizeHtmlToXhtml(data.results[0]),
          workInfo: data.work_info as Work,
        };
      },
    });
  }

  let htmlStr: string | null = null;
  try {
    htmlStr = await IndexedDbFuncs.getFile(fileName) as string;
  } catch {
    // Ignore file not found.
  }

  let workInfo = ({} as Work);
  const bookmark = findBookmark(work, fileName);

  if (htmlStr !== null && bookmark !== undefined && !update) {
    workInfo = bookmark.work!;
  } else {
    if (htmlFile) {
      const res = await Globals.axiosInstance.get(`/${htmlFile}`, {
        responseType: 'arraybuffer',
      });
      let tryDecoder = new TextDecoder();
      let tryDecodeHtmlStr = tryDecoder.decode(res.data);
      if (tryDecodeHtmlStr.includes('charset=big5')) {
        htmlStr = new TextDecoder('big5').decode(res.data);
      } else {
        htmlStr = tryDecodeHtmlStr;
      }
    } else {
      let data: any;
      switch (cbetaOfflineDbMode) {
        case CbetaDbMode.OfflineIndexedDb:
        case CbetaDbMode.OfflineFileSystemV2:
        case CbetaDbMode.OfflineFileSystemV3:
          data = await fetchJuanFromOfflineDb(work, juan, cbetaOfflineDbMode);
          break;
        case CbetaDbMode.OfflineFileSystem:
          Globals.electronBackendApi?.send("toMain", { event: 'fetchJuan', work, juan });
          data = await new Promise((ok, fail) => {
            Globals.electronBackendApi?.receiveOnce("fromMain", (data: any) => {
              switch (data.event) {
                case 'fetchJuan':
                  ok(data);
                  break;
              }
            });
          });
          break;
      }
      htmlStr = data.results[0];
      workInfo = data.work_info;
    }

    htmlStr = normalizeHtmlToXhtml(htmlStr!);
  }
  return { htmlStr, workInfo };
}

export function prefetchJuan(work: string, juan: string, cbetaOfflineDbMode: CbetaDbMode): void {
  if (cbetaOfflineDbMode !== CbetaDbMode.Online) {
    return;
  }

  const fileName = Globals.getFileName(work, juan);
  if (onlineJuanCache.hasInMemory(fileName)) {
    return;
  }

  const run = () => {
    fetchJuan(work, juan, null, false, cbetaOfflineDbMode).catch(() => {
      // Silently ignore prefetch failures.
    });
  };

  if (typeof window !== 'undefined' && typeof (window as any).requestIdleCallback === 'function') {
    (window as any).requestIdleCallback(run);
  } else {
    setTimeout(run, 1500);
  }
}
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  addNote as addNoteApi,
  deleteSource,
  loadContext,
  updateSource,
  uploadFiles,
  type ContextSource,
  type ContextTopic,
  type ContextView,
  type NoteInput,
  type UploadResult,
} from '../../../integrations/contextApi';
import { useActions } from '../../../store/hooks';

export type ContextLoad = { status: 'loading' } | { status: 'ready'; view: ContextView } | { status: 'failed'; reason: string };

export interface BusinessContext {
  load: ContextLoad;
  uploading: boolean;
  /** Source ids with a change still out. */
  busy: ReadonlySet<string>;
  reload: () => void;
  addNote: (input: NoteInput) => Promise<boolean>;
  upload: (files: readonly File[], topic: ContextTopic, pinned: boolean) => Promise<UploadResult | null>;
  setPinned: (source: ContextSource, pinned: boolean) => void;
  setTopic: (source: ContextSource, topic: ContextTopic) => void;
  remove: (source: ContextSource) => Promise<boolean>;
}

/**
 * The business context page's data. After every change the whole list is read again: it is small,
 * and the counts per topic stay right. A change from a stale page (409) reloads too.
 */
export function useBusinessContext(): BusinessContext {
  const { toast } = useActions();
  const [load, setLoad] = useState<ContextLoad>({ status: 'loading' });
  const [uploading, setUploading] = useState(false);
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const alive = useRef(true);

  const reload = useCallback(() => {
    void loadContext().then((r) => {
      if (!alive.current) return;
      setLoad(r.ok ? { status: 'ready', view: r.data } : { status: 'failed', reason: r.message });
    });
  }, []);

  useEffect(() => {
    alive.current = true;
    reload();
    return () => {
      alive.current = false;
    };
  }, [reload]);

  const withSource = useCallback(
    async <T,>(source: ContextSource, call: () => Promise<{ ok: true; data: T } | { ok: false; code: string; message: string }>, failTitle: string): Promise<T | null> => {
      setBusy((b) => new Set([...b, source.id]));
      try {
        const r = await call();
        if (!alive.current) return null;
        if (!r.ok) {
          toast({ tone: 'warn', title: failTitle, body: r.message });
          if (r.code === 'stale') reload();
          return null;
        }
        reload();
        return r.data;
      } finally {
        if (alive.current) setBusy((b) => new Set([...b].filter((id) => id !== source.id)));
      }
    },
    [toast, reload],
  );

  const addNote = useCallback(
    async (input: NoteInput) => {
      const r = await addNoteApi(input);
      if (!alive.current) return false;
      if (!r.ok) {
        toast({ tone: 'warn', title: 'Note not saved', body: r.message });
        return false;
      }
      toast({ tone: 'good', title: `${r.data.title}: saved`, body: r.data.masked ? `${r.data.masked} personal detail(s) were removed. Agents get it from their next job.` : 'Agents get it from their next job.' });
      reload();
      return true;
    },
    [toast, reload],
  );

  const upload = useCallback(
    async (files: readonly File[], topic: ContextTopic, pinned: boolean): Promise<UploadResult | null> => {
      setUploading(true);
      try {
        const r = await uploadFiles(files, topic, pinned);
        if (!alive.current) return null;
        if (!r.ok) {
          toast({ tone: 'warn', title: 'Upload failed', body: r.message });
          return null;
        }
        const { added, failed } = r.data;
        if (added.length) toast({ tone: failed.length ? 'info' : 'good', title: `${added.length} ${added.length === 1 ? 'file' : 'files'} added`, body: failed.length ? `${failed.length} could not be read: see below.` : 'Agents get the parts that matter from their next job.' });
        else toast({ tone: 'warn', title: 'Nothing was added', body: 'None of the files could be read: see below.' });
        reload();
        return r.data;
      } finally {
        if (alive.current) setUploading(false);
      }
    },
    [toast, reload],
  );

  const setPinned = useCallback(
    (source: ContextSource, pinned: boolean) => {
      void withSource(source, () => updateSource(source, { pinned }), 'Not changed');
    },
    [withSource],
  );

  const setTopic = useCallback(
    (source: ContextSource, topic: ContextTopic) => {
      void withSource(source, () => updateSource(source, { topic }), 'Not changed');
    },
    [withSource],
  );

  const remove = useCallback(
    async (source: ContextSource) => {
      const gone = await withSource(source, () => deleteSource(source), 'Not deleted');
      if (gone) toast({ tone: 'info', title: `${source.title}: deleted`, body: 'Agents no longer get it.' });
      return Boolean(gone);
    },
    [withSource, toast],
  );

  return { load, uploading, busy, reload, addNote, upload, setPinned, setTopic, remove };
}

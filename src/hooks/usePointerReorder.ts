import { useRef, useState } from 'react';

interface UsePointerReorderOptions {
  ids: string[];
  axis: 'x' | 'y';
  onCommit: (nextIds: string[]) => void;
}

export function usePointerReorder({ ids, axis, onCommit }: UsePointerReorderOptions) {
  const itemRefs = useRef<Map<string, HTMLElement>>(new Map());
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [previewIds, setPreviewIds] = useState<string[] | null>(null);
  const dragMeta = useRef<{
    id: string;
    startCoord: number;
    hasMoved: boolean;
    currentOrder: string[];
  } | null>(null);
  const suppressNextClickRef = useRef(false);

  const registerRef = (id: string) => (el: HTMLElement | null) => {
    if (el) {
      itemRefs.current.set(id, el);
    } else {
      itemRefs.current.delete(id);
    }
  };

  const handlePointerDown = (id: string, e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const startCoord = axis === 'x' ? e.clientX : e.clientY;
    dragMeta.current = {
      id,
      startCoord,
      hasMoved: false,
      currentOrder: [...ids],
    };

    const onMove = (moveEvent: PointerEvent) => {
      const meta = dragMeta.current;
      if (!meta) return;
      const coord = axis === 'x' ? moveEvent.clientX : moveEvent.clientY;
      if (!meta.hasMoved) {
        if (Math.abs(coord - meta.startCoord) < 6) return;
        meta.hasMoved = true;
        setDraggingId(meta.id);
        setPreviewIds([...meta.currentOrder]);
      }

      // Determine insertion index based on midpoint of sibling rects
      const rects: Array<{ id: string; mid: number }> = [];
      for (const itemId of meta.currentOrder) {
        const node = itemRefs.current.get(itemId);
        if (!node) continue;
        const r = node.getBoundingClientRect();
        const mid = axis === 'x' ? r.left + r.width / 2 : r.top + r.height / 2;
        rects.push({ id: itemId, mid });
      }

      const withoutDragged = meta.currentOrder.filter((x) => x !== meta.id);
      let insertAt = withoutDragged.length;
      let idx = 0;
      for (const item of rects) {
        if (item.id === meta.id) continue;
        if (coord < item.mid) {
          insertAt = idx;
          break;
        }
        idx += 1;
      }

      const nextOrder = [...withoutDragged];
      nextOrder.splice(insertAt, 0, meta.id);

      const changed = nextOrder.some((val, i) => val !== meta.currentOrder[i]);
      if (changed) {
        meta.currentOrder = nextOrder;
        setPreviewIds(nextOrder);
      }
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);

      const meta = dragMeta.current;
      dragMeta.current = null;
      setDraggingId(null);
      setPreviewIds(null);

      if (meta?.hasMoved) {
        suppressNextClickRef.current = true;
        window.setTimeout(() => {
          suppressNextClickRef.current = false;
        }, 50);
        const orderChanged = meta.currentOrder.some((val, i) => val !== ids[i]);
        if (orderChanged) {
          onCommit(meta.currentOrder);
        }
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const shouldSuppressClick = () => suppressNextClickRef.current;

  return {
    orderedIds: previewIds ?? ids,
    draggingId,
    registerRef,
    handlePointerDown,
    shouldSuppressClick,
  };
}

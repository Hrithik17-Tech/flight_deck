import { Trash2 } from 'lucide-react';
import { useState } from 'react';
import type { LiveIdea } from '../../../integrations/radarApi';
import { Button } from '../../../ui/Button';
import { Modal } from '../../../ui/Modal';

interface DeleteCardModalProps {
  idea: LiveIdea | null;
  onClose: () => void;
  onDelete: (idea: LiveIdea) => Promise<boolean>;
}

/** Deleting a card cannot be undone: say what goes with it, and ask once. */
export function DeleteCardModal({ idea, onClose, onDelete }: DeleteCardModalProps) {
  const [deleting, setDeleting] = useState(false);
  if (!idea) return null;
  const confirm = async () => {
    setDeleting(true);
    const gone = await onDelete(idea);
    setDeleting(false);
    if (gone) onClose();
  };
  return (
    <Modal open onClose={onClose} size="sm" icon={<Trash2 size={18} className="text-bad-ink" />} title={`Delete “${idea.title}”?`} subtitle="This can’t be undone.">
      <div className="space-y-4" data-testid="delete-card">
        <p className="text-[13.5px] text-ink-2">
          The card goes for good, with its agent runs and its history. Outside signals that fed it stay, no longer linked. Radar automations remember it and won’t suggest it again. The audit log keeps a note of what was deleted and by whom.
        </p>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>Keep it</Button>
          <Button variant="danger" icon={<Trash2 size={15} />} disabled={deleting} onClick={() => void confirm()}>
            {deleting ? 'Deleting…' : 'Delete the card'}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

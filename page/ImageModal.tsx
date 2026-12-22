import { X } from "lucide-react";
import { Modal } from "@rightplace/ui";

export interface ShownImage { src: string; name: string }

/** One image of the chat, as large as the page allows. A click on it or beside it, Escape and the button close it. */
export function ImageModal({ image, onClose }: { image: ShownImage | null; onClose: () => void }) {
  return (
    <Modal open={image !== null} onClose={onClose} aria-label={image?.name ?? "Image"} maxWidth={1100}
      className="comp-agent-chat-image-modal flex max-h-[90vh] flex-col overflow-hidden">
      <div className="comp-agent-chat-image-modal__bar flex shrink-0 items-center gap-2 border-b border-border/40 pr-2 pl-4" style={{ height: "var(--toolbar-height)" }}>
        <span className="comp-agent-chat-image-modal__name mr-auto min-w-0 truncate" title={image?.name}>{image?.name}</span>
        <button type="button" className="comp-agent-chat-image-modal__close flex size-6 shrink-0 items-center justify-center rounded hover:bg-foreground/5" aria-label="Close image" title="Close" onClick={onClose}>
          <X size={15} />
        </button>
      </div>
      {image && (
        <div className="comp-agent-chat-image-modal__body flex min-h-0 flex-1 items-center justify-center p-3" onClick={onClose}>
          <img src={image.src} alt={image.name} className="comp-agent-chat-image-modal__img block max-h-[calc(90vh-5rem)] max-w-full rounded-md object-contain" />
        </div>
      )}
    </Modal>
  );
}

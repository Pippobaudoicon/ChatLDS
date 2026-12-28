import type { ComponentProps } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

/** Asks before deleting a chat or closing a public link. */
export function ConfirmDialog({
  open,
  busy,
  title,
  description,
  error,
  cancel,
  confirm,
  finalFocus,
  onClose,
  onConfirm,
}: {
  open: boolean;
  /** The request is running: the window stays until the answer. */
  busy: boolean;
  title: string;
  description: string;
  error?: string | false;
  cancel: string;
  confirm: string;
  finalFocus?: ComponentProps<typeof DialogContent>["finalFocus"];
  onClose: () => void;
  onConfirm: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={(next) => !next && !busy && onClose()}>
      <DialogContent showCloseButton={false} finalFocus={finalFocus}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription className="wrap-anywhere">{description}</DialogDescription>
        </DialogHeader>
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" disabled={busy} focusableWhenDisabled onClick={onClose}>
            {cancel}
          </Button>
          <Button variant="destructive" disabled={busy} focusableWhenDisabled onClick={onConfirm}>
            {confirm}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

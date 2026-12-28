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
import type { UiLanguage } from "@/lib/types";

import { uiText } from "./i18n";

/** Asks before closing a public link, in the share window and in the account's list. */
export function StopSharingDialog({
  open,
  busy,
  language,
  finalFocus,
  onClose,
  onConfirm,
}: {
  open: boolean;
  /** The link is being closed: the window stays until the answer. */
  busy: boolean;
  language: UiLanguage;
  finalFocus?: ComponentProps<typeof DialogContent>["finalFocus"];
  onClose: () => void;
  onConfirm: () => void;
}) {
  const text = uiText(language);
  return (
    <Dialog open={open} onOpenChange={(next) => !next && !busy && onClose()}>
      <DialogContent showCloseButton={false} finalFocus={finalFocus}>
        <DialogHeader>
          <DialogTitle>{text.share.stopTitle}</DialogTitle>
          <DialogDescription>{text.share.stopInfo}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" disabled={busy} focusableWhenDisabled onClick={onClose}>
            {text.sidebar.cancel}
          </Button>
          <Button variant="destructive" disabled={busy} focusableWhenDisabled onClick={onConfirm}>
            {text.share.stop}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

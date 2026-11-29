import { LogIn, Clock } from 'lucide-react';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '../ui/dialog';
import { Button } from '../ui/button';

/** The dialog itself; loaded only when a session actually expires. */
export function SessionExpiredDialog({ open, onOpenChange, onLogin }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <div className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-full bg-amber-50">
            <Clock className="h-7 w-7 text-amber-600" />
          </div>
          <DialogTitle className="text-center">Session expired</DialogTitle>
          <DialogDescription className="text-center">
            Your session has expired. Please log in again to continue.
          </DialogDescription>
        </DialogHeader>
        <Button onClick={onLogin} className="mt-4 w-full gap-1.5">
          <LogIn className="h-4 w-4" /> Log in again
        </Button>
      </DialogContent>
    </Dialog>
  );
}

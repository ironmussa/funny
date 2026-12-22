/** The tool and input an approval card shows. */
export interface PermissionSubject {
  toolName: string;
  toolInput?: string;
}

const SHOWN_INPUT_CHARS = 2000;
const CUT_MARK = '…';

/** A pending request as the card shows it: a long input is cut short. */
export function shownPermission({ toolName, toolInput }: PermissionSubject): PermissionSubject {
  const long = toolInput !== undefined && toolInput.length > SHOWN_INPUT_CHARS;
  return {
    toolName,
    toolInput: long ? toolInput.slice(0, SHOWN_INPUT_CHARS) + CUT_MARK : toolInput,
  };
}

/** Whether this is a card's shortened text and not the input of a call. */
export function isCutShort({ toolInput }: PermissionSubject): boolean {
  return (
    toolInput !== undefined &&
    toolInput.length === SHOWN_INPUT_CHARS + CUT_MARK.length &&
    toolInput.endsWith(CUT_MARK)
  );
}

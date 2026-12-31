// #1794 slice 5b [automapal-orcie-fe-3] (docs/design/d1794-channel-files.md §4.2 step 4, §10 item 5): a media type and, in a word,
// whether a guest's file of that type is let in, held for the owner or blocked, so the class never rests on colour. Shared with
// fe-2's type list (slice 5a); `letIn` is the binding's owner-let-in types.
import { channelFileMediaType, channelFileTypeClass } from "./contract";
import { useT } from "./i18n";

export function FileTypeChip({ type, letIn }: { type: string; letIn?: readonly string[] | undefined }) {
  const tr = useT();
  const cls = channelFileTypeClass(type, letIn ?? []);
  return (
    <span className="file-type-chip" data-testid="file-type-chip" data-class={cls}>
      <code>{channelFileMediaType(type)}</code> <span className="file-type-word">{tr(`files.type.${cls}`)}</span>
    </span>
  );
}

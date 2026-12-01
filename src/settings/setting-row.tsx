import type { ReactNode } from "react";
import type { IconComponent } from "@/lib/icon-context";

/** One labelled row in a Settings card: optional icon, title, description, control. */
export function SettingRow({
  icon: Icon,
  title,
  description,
  children,
}: {
  icon?: IconComponent;
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex min-h-[76px] items-center gap-4 px-4 py-3">
      {Icon && (
        <div className="flex size-9 shrink-0 items-center justify-center rounded-[10px] bg-surface-3 text-muted-foreground shadow-surface-1">
          <Icon size={18} strokeWidth={1.8} />
        </div>
      )}
      <div className="min-w-0 flex-1">
        <div className="text-[13px] font-medium text-foreground">{title}</div>
        {description && (
          <div className="mt-0.5 text-[11px] leading-4 text-muted-foreground">{description}</div>
        )}
      </div>
      <div className="flex shrink-0 items-center">{children}</div>
    </div>
  );
}

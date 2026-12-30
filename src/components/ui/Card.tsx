import type { HTMLAttributes, ReactNode, Ref } from "react";
import { cn } from "./cn";

export interface CardProps extends HTMLAttributes<HTMLDivElement> {
  padding?: "none" | "sm" | "md" | "lg";
  ref?: Ref<HTMLDivElement>;
}

const PAD_CLASSES = {
  none: "",
  sm: "p-3",
  md: "p-4",
  lg: "p-5",
};

function CardRoot({ padding = "md", className, ref, ...props }: CardProps) {
  return (
    <div
      ref={ref}
      className={cn("apex-surface rounded-[10px]", PAD_CLASSES[padding], className)}
      {...props}
    />
  );
}

function CardHeader({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        "flex items-start justify-between gap-3 pb-3 border-b border-[var(--border-subtle)]",
        className
      )}
      {...props}
    />
  );
}

function CardTitle({
  as = "h3",
  className,
  children,
}: {
  as?: "h2" | "h3" | "div";
  className?: string;
  children: ReactNode;
}) {
  const Tag = as;
  return (
    <Tag className={cn("apex-card-title text-[13.5px] text-[var(--fg-primary)]", className)}>
      {children}
    </Tag>
  );
}

function CardDescription({ className, ...props }: HTMLAttributes<HTMLParagraphElement>) {
  return (
    <p
      className={cn("text-xs text-[var(--fg-secondary)] leading-relaxed mt-0.5", className)}
      {...props}
    />
  );
}

function CardBody({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("pt-3", className)} {...props} />;
}

function CardFooter({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        "pt-3 mt-3 border-t border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-2",
        className
      )}
      {...props}
    />
  );
}

function CardInset({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        "rounded-md bg-[var(--bg-inset)] border border-[var(--border-subtle)]",
        className
      )}
      {...props}
    />
  );
}

export const Card = /*#__PURE__*/ Object.assign(CardRoot, {
  Header: CardHeader,
  Title: CardTitle,
  Description: CardDescription,
  Body: CardBody,
  Footer: CardFooter,
  Inset: CardInset,
});

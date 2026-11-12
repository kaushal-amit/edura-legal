'use client';
/**
 * Forms (Phase 10): react-hook-form + zod, on the design-system Field.
 *
 *   const form = useZodForm(schema, { defaultValues: { email: '' } });
 *   <Form form={form} onSubmit={(v) => save.mutate(v)}>
 *     <FormField form={form} name="email" label={t('email')} required>
 *       {(f) => <Input type="email" autoComplete="email" {...f} />}
 *     </FormField>
 *     <FormRootError form={form} />
 *     <SubmitButton form={form}>{t('save')}</SubmitButton>
 *   </Form>
 *
 * Validation messages are translated: the zod error map installed by <ValidationMessages /> (in Providers) turns
 * zod issues into `validation.*` strings in the UI language. A schema can also pass a key directly, e.g.
 * `.refine(fn, { message: 'validation.passwordsMatch' })`. Errors show after a field is touched or on submit,
 * focus moves to the first invalid field, and every input gets id / aria-invalid / aria-describedby.
 */
import * as React from 'react';
import { useTranslations } from 'next-intl';
import {
  useForm, type DefaultValues, type FieldPath, type FieldValues, type Path, type SubmitHandler,
  type UseFormProps, type UseFormRegisterReturn, type UseFormReturn,
} from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import type { z, ZodTypeAny } from 'zod';
import { translateMessage, type T } from './validation';
export { makeZodErrorMap, translateMessage, ValidationMessages } from './validation';
import { cn } from '@/lib/utils';
import { Button, type ButtonProps } from './button';

// ── Form hook and components ────────────────────────────
/** useForm with a zod schema: validates on blur, then on change once a field has an error. */
export function useZodForm<S extends ZodTypeAny>(
  schema: S,
  options: Omit<UseFormProps<z.input<S>, unknown, z.output<S>>, 'resolver'> & { defaultValues?: DefaultValues<z.input<S>> } = {},
): UseFormReturn<z.input<S>, unknown, z.output<S>> {
  return useForm<z.input<S>, unknown, z.output<S>>({ mode: 'onTouched', shouldFocusError: true, ...options, resolver: zodResolver(schema) });
}

/** A <form> bound to react-hook-form; `noValidate` so the translated messages show instead of the browser's. */
export function Form<TValues extends FieldValues, TOut extends FieldValues>({
  form, onSubmit, className, children, ...props
}: Omit<React.FormHTMLAttributes<HTMLFormElement>, 'onSubmit'> & {
  form: UseFormReturn<TValues, unknown, TOut>;
  onSubmit: SubmitHandler<TOut>;
}) {
  return (
    // method="post": if JavaScript fails to load, a native submit must never put field values (passwords, tokens) in
    // the URL, where they would land in server logs and browser history. With JavaScript, onSubmit handles it.
    <form noValidate method="post" className={className} onSubmit={form.handleSubmit(onSubmit)} {...props}>
      {children}
    </form>
  );
}

/** Props spread onto the control by <FormField>. */
export type FieldControlProps = UseFormRegisterReturn & {
  id: string;
  'aria-invalid'?: boolean; 'aria-describedby'?: string; 'aria-required'?: boolean;
};

/**
 * A labelled field with its validation message. Pass a render function that spreads the props onto the control
 * (Input, Textarea, Select). For controlled widgets (Switch, Checkbox, custom pickers) use `form.watch` /
 * `form.setValue` with `render` receiving `value` and `setValue`.
 */
export function FormField<TValues extends FieldValues, TOut extends FieldValues, TName extends FieldPath<TValues>>({
  form, name, label, hint, required, className, children, render,
}: {
  form: UseFormReturn<TValues, unknown, TOut>;
  name: TName;
  label: string;
  hint?: React.ReactNode;
  required?: boolean;
  className?: string;
  children?: (control: FieldControlProps) => React.ReactNode;
  render?: (a: { value: TValues[TName]; setValue: (v: TValues[TName]) => void; invalid: boolean; id: string }) => React.ReactNode;
}) {
  const baseId = React.useId();
  const id = `${baseId}-${String(name).replace(/[^a-zA-Z0-9_-]/g, '-')}`;
  const error = name.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], form.formState.errors) as
    { message?: string } | undefined;
  const tv = useTranslations('validation') as unknown as T;
  const message = translateMessage(error?.message, tv);
  const describedBy = message ? `${id}-error` : hint ? `${id}-hint` : undefined;
  const control: FieldControlProps = {
    ...form.register(name as Path<TValues>),
    id,
    'aria-invalid': message ? true : undefined, 'aria-describedby': describedBy, 'aria-required': required || undefined,
  };
  return (
    <div className={cn('flex flex-col gap-1.5', className)}>
      <label htmlFor={id} className="text-xs font-medium text-fg-muted">
        {label}
        {required && <span aria-hidden className="ml-0.5 text-negative">*</span>}
      </label>
      {render
        ? render({
          value: form.watch(name as Path<TValues>) as TValues[TName],
          setValue: (v) => form.setValue(name as Path<TValues>, v as never, { shouldDirty: true, shouldTouch: true, shouldValidate: true }),
          invalid: !!message,
          id,
        })
        : children?.(control)}
      {message
        ? <p id={`${id}-error`} role="alert" className="text-xs text-negative">{message}</p>
        : hint ? <p id={`${id}-hint`} className="text-xs leading-relaxed text-fg-subtle">{hint}</p> : null}
    </div>
  );
}

/** Shows a form-level error (set with `form.setError('root', { message })`, e.g. from the server). */
export function FormRootError<TValues extends FieldValues, TOut extends FieldValues>({ form, className }: {
  form: UseFormReturn<TValues, unknown, TOut>; className?: string;
}) {
  const tv = useTranslations('validation') as unknown as T;
  const message = translateMessage(form.formState.errors.root?.message, tv);
  if (!message) return null;
  return <p role="alert" className={cn('rounded-md border border-negative/30 bg-negative-soft px-3 py-2 text-ui text-negative', className)}>{message}</p>;
}

/** Submit button that shows a spinner while submitting. Stays enabled so a click reveals what is missing. */
export function SubmitButton<TValues extends FieldValues, TOut extends FieldValues>({ form, loading, children, ...props }: Omit<ButtonProps, 'form'> & {
  form: UseFormReturn<TValues, unknown, TOut>;
}) {
  return (
    <Button type="submit" loading={loading || form.formState.isSubmitting} {...props}>
      {children}
    </Button>
  );
}

# Upstream provenance

Source [Block Buzz App](https://github.com/block/buzz-app/tree/352f46e77e4eb0682fe2c29b7139f823f2effc74), pin `352f46e77e4eb0682fe2c29b7139f823f2effc74`. The upstream Apache License 2.0 and NOTICE are included.

| Local file | Upstream path | Original Git blob |
| --- | --- | --- |
| `Composer.tsx` | `src/shared/design-system/ui/Composer.tsx` | `10c26af979a0c952b1e3f31231b0ee196ca7f000` |
| `composer.css` | `src/shared/design-system/styles/composer.css` | `17ee7e9464cdd7f70bcf609a89a4bc6589a46290` |

The frame retains the upstream textarea, context slot, tools and trailing tool slots, submission conditions, status and error regions, and their source ordering. The native submit button implements the single toolbar/ghost variant of Buzz’s `src/shared/design-system/ui/IconButton.tsx` and `src/shared/design-system/styles/components.css`. The rest of the Buzz button system requires Base UI and the app’s icon barrel.

The native button embeds the same Tabler icons that Buzz resolves from `@tabler/icons-react@3.46.0` in `src/shared/design-system/icons/index.ts`. Their [Arrow Up](https://github.com/tabler/tabler-icons/blob/v3.46.0/icons/outline/arrow-up.svg) and [Loader 2](https://github.com/tabler/tabler-icons/blob/v3.46.0/icons/outline/loader-2.svg) paths, drawing attributes, and 24-unit view box are reproduced in JSX. The Tabler MIT license is included as `LICENSE.tabler`.

The stylesheet expands the four Tailwind applications using the role values in upstream `materials.css`, `typography.css`, and `tokens.css`. The light and dark color aliases and spacing values are scoped to the composer. Fonts fall back to the system stack if Inter is unavailable. The visible submit affordance follows the source toolbar size.

Room passes standard textarea accessibility, selection, composition, and paste handlers to its public inline mention adapter. The value callback also receives the original change event, allowing the adapter to distinguish native input and paste from a selected recipient.

An optional editor decoration slot renders behind the unchanged textarea. Room uses it to distinguish the exact selected range visually, while the textarea continues to own input, selection and IME.

Room can supply a specific button label with `submitLabel`, prevent submission while preserving editability with `sendDisabled`, and set native textarea behavior through `textareaProps`. During a send, the input becomes read-only and keeps focus. Room manages drafts, recipients, and submission. The component requires React and ordinary CSS, with no additional package.

The Room workspace supplies `submitText` for a visible Send button and uses the existing tools slot for compact audience and checkout context.

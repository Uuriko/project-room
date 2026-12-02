# Upstream provenance

Source [Block Buzz App](https://github.com/block/buzz-app/tree/352f46e77e4eb0682fe2c29b7139f823f2effc74), pin `352f46e77e4eb0682fe2c29b7139f823f2effc74`. The upstream Apache License 2.0 and NOTICE are included.

Imported these files byte for byte from the upstream paths:

- `src/features/channel-navigation/SidebarFrame.tsx`
- `src/features/channel-navigation/SidebarFrame.module.css`
- `src/shared/design-system/ui/SidebarNavigation.tsx`
- `src/shared/design-system/ui/Panel.tsx`

`index.ts` is the local export. The four upstream files have no outside runtime package dependency beyond React and the workbench's CSS Modules build. The Room shell provides its own surface and spacing token equivalents and its own sidebar content and scrolling. The imported frame owns slot geometry, the sidebar landmark, and optional tab-panel labeling. No Buzz app/service shell, storage, identity, or client routing was imported.

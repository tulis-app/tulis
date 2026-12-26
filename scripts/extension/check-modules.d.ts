// Names the check's build swaps for the built files' addresses.
declare module "tulis:engine" {
  export * from "@tulis/pena";
}

declare module "tulis:starter" {
  export function activate(context: {
    readonly subscriptions: { dispose(): unknown }[];
    readonly extension: { readonly packageJSON: unknown };
    readonly extensionUri: import("vscode").Uri;
    readonly workspaceState: {
      get(key: string): unknown;
      update(key: string, value: unknown): Thenable<void>;
    };
  }): void;
}

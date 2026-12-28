{
  description = "t3code-tui: terminal client for the t3code agent orchestration server";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
  };

  outputs =
    { self, nixpkgs }:
    let
      inherit (nixpkgs) lib;
      systems = [
        "x86_64-linux"
        "aarch64-linux"
      ];
      forAllSystems = f: lib.genAttrs systems (system: f nixpkgs.legacyPackages.${system});
    in
    {
      packages = forAllSystems (pkgs: {
        default = self.packages.${pkgs.stdenv.hostPlatform.system}.t3t;

        t3t = pkgs.stdenv.mkDerivation (finalAttrs: {
          pname = "t3code-tui";
          version = (lib.importJSON ./package.json).version;

          # Only what the build reads, so doc edits don't trigger a rebuild.
          src = lib.fileset.toSource {
            root = ./.;
            fileset = lib.fileset.unions [
              ./package.json
              ./pnpm-lock.yaml
              ./pnpm-workspace.yaml
              ./tsconfig.json
              ./scripts
              ./src
              ./vendor
            ];
          };

          pnpmDeps = pkgs.fetchPnpmDeps {
            inherit (finalAttrs) pname version;
            src = lib.fileset.toSource {
              root = ./.;
              fileset = lib.fileset.unions [
                ./package.json
                ./pnpm-lock.yaml
                ./pnpm-workspace.yaml
              ];
            };
            # 4 is the lowest version pnpm_11 still accepts.
            fetcherVersion = 4;
            hash = "sha256-8Qt9qffaInJZ96I9l+mxas8khplccokwpQHLJl2eOs8=";
          };

          nativeBuildInputs = [
            pkgs.nodejs_24
            pkgs.pnpm_11
            pkgs.pnpmConfigHook
            pkgs.makeWrapper
          ];

          buildPhase = ''
            runHook preBuild
            pnpm build
            runHook postBuild
          '';

          doCheck = true;
          checkPhase = ''
            runHook preCheck
            pnpm test
            runHook postCheck
          '';

          installPhase = ''
            runHook preInstall

            # Reinstall runtime dependencies only (pi-tui, effect, smol-toml),
            # dropping typescript/tsx from the closure.
            rm -rf node_modules
            pnpm install --offline --prod --frozen-lockfile --ignore-scripts

            # package.json has to sit next to dist: its "type": "module" makes
            # node load the compiled .js files as ESM.
            mkdir -p $out/lib/t3code-tui
            cp package.json $out/lib/t3code-tui/
            cp -r dist node_modules $out/lib/t3code-tui/
            find $out/lib/t3code-tui/dist \( -name '*.test.js' -o -name '*.test.js.map' \) -delete

            # Screenshots html_render pages; the one T3 Code downloads can't run on NixOS.
            # Its name inside the package differs per architecture.
            chrome=$(find ${pkgs.playwright-driver.components.chromium-headless-shell}/ \
              -type f \( -name chrome-headless-shell -o -name headless_shell \) -print -quit)
            test -x "$chrome"

            makeWrapper ${lib.getExe pkgs.nodejs_24} $out/bin/t3t \
              --set-default T3T_CHROME "$chrome" \
              --add-flags $out/lib/t3code-tui/dist/src/cli/main.js

            runHook postInstall
          '';

          meta = {
            description = "Terminal client for the t3code agent orchestration server";
            license = lib.licenses.mit;
            mainProgram = "t3t";
            platforms = lib.platforms.linux;
          };
        });
      });

      devShells = forAllSystems (pkgs: {
        default = pkgs.mkShell {
          name = "t3code-tui";
          packages = [
            pkgs.nodejs_24
            pkgs.pnpm_11
          ];
        };
      });
    };
}

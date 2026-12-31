#!/bin/sh
# Installs yap, or brings an installed one up to date:
#   curl -fsSL https://raw.githubusercontent.com/noxire-dev/yap/main/install.sh | sh
# It gets Bun if there is none, puts yap in ~/.yap/app and runs src/install.ts there, which does the rest.
# YAP_HOME is where yap lives, YAP_REPO where it comes from; YAP_NO_PATH=1 leaves your PATH alone. `yap uninstall` takes it all out again.
set -eu

fail() {
  printf 'yap: %s\n' "$1" >&2
  exit 1
}

# All of it in a function, so a download that broke off runs nothing.
main() {
  home=${YAP_HOME:-$HOME/.yap}
  app=$home/app
  bin=${BUN_INSTALL:-$HOME/.bun}/bin
  had=$PATH

  # On a Mac without the developer tools there is a git that only offers to install them.
  git --version >/dev/null 2>&1 || fail 'needs git. Install it, then run this again.'
  command -v curl >/dev/null || fail 'needs curl. Install it, then run this again.'
  PATH=$bin:$PATH
  export PATH
  if ! command -v bun >/dev/null; then
    command -v bash >/dev/null && command -v unzip >/dev/null || fail 'Bun, which yap runs on, needs bash and unzip to install. Install them, then run this again.'
    echo 'Installing Bun, which yap runs on...'
    curl -fsSL https://bun.sh/install | bash >/dev/null 2>&1 || fail 'Bun did not install. See https://bun.sh, then run this again.'
    command -v bun >/dev/null || fail "Bun is installed, but not in $bin. Open a new terminal and run this again."
  fi

  if [ -d "$app/.git" ]; then
    echo 'Updating yap...'
    git -C "$app" pull -q --ff-only || fail "couldn't update $app. What git says is above."
  else
    [ ! -e "$app" ] || fail "$app is there and is not yap. Move it away, then run this again."
    echo 'Getting yap...'
    mkdir -p "$home"
    chmod 700 "$home"
    git clone -q --depth 1 "${YAP_REPO:-https://github.com/noxire-dev/yap}" "$app" || fail "couldn't get yap. What git says is above."
  fi

  (cd "$home" && bun --no-env-file "--config=$app/src/empty.toml" "$app/src/install.ts") </dev/null || exit 1

  case "${YAP_NO_PATH:+:$bin}:$had:" in
    *":$bin:"*) ;;
    *)
      case ${SHELL:-} in
        */zsh) rc=${ZDOTDIR:-$HOME}/.zshrc line="export PATH=\"$bin:\$PATH\"" ;;
        */fish) rc=${XDG_CONFIG_HOME:-$HOME/.config}/fish/config.fish line="fish_add_path \"$bin\"" ;;
        */bash) rc=$HOME/.bashrc line="export PATH=\"$bin:\$PATH\"" ;;
        *) rc=$HOME/.profile line="export PATH=\"$bin:\$PATH\"" ;;
      esac
      # A Mac's terminal opens login shells, and bash reads only this one there.
      [ "$(uname)" = Darwin ] && [ "$rc" = "$HOME/.bashrc" ] && rc=$HOME/.bash_profile
      if ! grep -qsF "$line" "$rc"; then
        mkdir -p "$(dirname "$rc")"
        printf '\n# yap\n%s\n' "$line" >>"$rc"
      fi
      printf '\nOpen a new terminal first: `yap` works from there on.\n'
      ;;
  esac
}

main

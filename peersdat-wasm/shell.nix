{ pkgs ? import <nixpkgs> {} }:

pkgs.mkShell {
    nativeBuildInputs = [
      pkgs.cargo
      pkgs.rustc # with the wasm32-unknown-unknown standard library
      pkgs.rustfmt
      pkgs.clippy
      pkgs.lld # linker for wasm32-unknown-unknown
      pkgs.wasm-bindgen-cli
      pkgs.binaryen # wasm-opt
    ];
}

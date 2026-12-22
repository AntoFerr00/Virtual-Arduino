# Footprint library licence

`footprints.json` is derived from the official [KiCad footprint library](https://gitlab.com/kicad/libraries/kicad-footprints)
(version 9.0.0), converted by `scripts/build-pcb-library.mjs`. The pin names in `parts.ts` were taken from the
[KiCad symbol library](https://gitlab.com/kicad/libraries/kicad-symbols), same version.

The KiCad libraries are licensed under the
[Creative Commons CC-BY-SA 4.0 License](https://creativecommons.org/licenses/by-sa/4.0/legalcode), with the following exception:

> To the extent that the creation of electronic designs that use 'Licensed Material' can be considered to be
> 'Adapted Material', then the copyright holder waives article 3 of the license with respect to these designs and any
> generated files which use data provided as part of the 'Licensed Material'.

So `footprints.json` itself stays under CC-BY-SA 4.0, while the boards you design with it (and their Gerber, BOM and
placement files) are yours, with no attribution or share-alike obligation.

#!/bin/bash
# Build the car models of the replay in Blender, one script per iRacing class.
#
#   bash scripts/cars/build.sh            all of them
#   bash scripts/cars/build.sh gt4 gtp    only these
#
# The raw models land in scripts/cars/out, with a few pictures of each in
# scripts/cars/shots. Compress them into the app afterwards:
#
#   node scripts/cars/pack.mjs scripts/cars/out public/carmodels/classes
#
# BLENDER points to the program if it is not where it is looked for here.
cd "$(dirname "$0")" || exit 1
BLENDER=${BLENDER:-"/c/Program Files/Blender Foundation/Blender 5.2/blender.exe"}
mkdir -p out shots
cars=("$@")
if [ ${#cars[@]} -eq 0 ]; then
  for f in *.py; do case $f in kit.py|*_parts.py) ;; *) cars+=("${f%.py}") ;; esac; done
fi
for car in "${cars[@]}"; do
  echo "== $car"
  "$BLENDER" -b --factory-startup -P "$car.py" -- out shots 2>&1 | grep -E "SIZE|TRIS|MISSING|WARNING|EXPORTED|Error|Traceback|File \""
done

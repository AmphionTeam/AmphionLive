.PHONY: build run test dmg
PYTHON ?= python3
build:
	./Scripts/build.sh
run: build
	.build/AmphionLive.app/Contents/MacOS/AmphionLive
test:
	./Scripts/test.sh
dmg: build
	"$(PYTHON)" Scripts/package.py
	"$(PYTHON)" Tests/test_dmg.py

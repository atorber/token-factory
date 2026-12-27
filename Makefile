.PHONY: dev-api dev-web build run test clean

dev-api:
	cd backend && go run ./cmd/server

dev-web:
	cd web && npm run dev

build:
	cd web && npm install && npm run build
	cd backend && go build -o ../bin/token-factory ./cmd/server

run: build
	cd backend && ../bin/token-factory

test:
	cd backend && go test -v ./...
	cd web && npm run build

clean:
	rm -rf bin data/state.json data/objects web/dist

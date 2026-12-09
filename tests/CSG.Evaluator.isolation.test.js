import {
	ADDITION,
	Brush,
	Evaluator,
	INTERSECTION,
	SUBTRACTION,
} from '../src';
import { BoxGeometry, MeshStandardMaterial, SphereGeometry } from 'three';

function makeBox( x = 0 ) {

	const brush = new Brush( new BoxGeometry() );
	brush.position.x = x;
	brush.updateMatrixWorld();
	return brush;

}

describe( 'Evaluator state isolation between requests', () => {

	it( 'does not leave materials or groups on a target that becomes empty.', () => {

		const evaluator = new Evaluator();

		// first produce a populated result into the target
		const target = new Brush();
		evaluator.evaluate( makeBox( 0 ), makeBox( 0.25 ), ADDITION, target );
		expect( target.geometry.drawRange.count ).toBeGreaterThan( 0 );
		expect( target.geometry.groups.length ).toBeGreaterThan( 0 );
		const firstMaterialCount = target.material.length;

		// then compute an empty intersection into the same target
		evaluator.evaluate( makeBox( - 5 ), makeBox( 5 ), INTERSECTION, target );

		expect( target.geometry.groups ).toHaveLength( 0 );
		expect( target.geometry.drawRange.count ).toBe( 0 );
		expect( target.material ).toEqual( [] );
		expect( target.material ).not.toHaveLength( firstMaterialCount );

		// nothing within the (empty) draw range can reference stale vertices
		for ( let i = 0; i < target.geometry.drawRange.count; i ++ ) {

			expect( target.geometry.index.array[ i ] ).toBeLessThan( target.geometry.attributes.position.count );

		}

	} );

	it( 'can produce a populated result again after an empty one on the same target.', () => {

		const evaluator = new Evaluator();
		const target = new Brush();

		evaluator.evaluate( makeBox( - 5 ), makeBox( 5 ), INTERSECTION, target );
		expect( target.geometry.drawRange.count ).toBe( 0 );

		evaluator.evaluate( makeBox( 0 ), makeBox( 0.25 ), SUBTRACTION, target );
		expect( target.geometry.drawRange.count ).toBeGreaterThan( 0 );
		expect( target.geometry.groups.length ).toBeGreaterThan( 0 );
		expect( target.material.length ).toBeGreaterThan( 0 );

		let total = 0;
		for ( const group of target.geometry.groups ) {

			expect( group.start ).toBe( total );
			total += group.count;

		}

		expect( total ).toBe( target.geometry.drawRange.count );

	} );

	it( 'reuses the target geometry buffers across repeated evaluations.', () => {

		const evaluator = new Evaluator();
		const a = new Brush( new SphereGeometry( 1, 20, 20 ) );
		const b = new Brush( new SphereGeometry( 0.6, 20, 20 ) );
		b.position.set( 0.5, 0.5, 0.5 );
		a.updateMatrixWorld();
		b.updateMatrixWorld();

		const target = new Brush();
		evaluator.evaluate( a, b, SUBTRACTION, target );

		const positionBuffer = target.geometry.attributes.position.array.buffer;
		const indexBuffer = target.geometry.index.array.buffer;

		evaluator.evaluate( a, b, SUBTRACTION, target );
		expect( target.geometry.attributes.position.array.buffer ).toBe( positionBuffer );
		expect( target.geometry.index.array.buffer ).toBe( indexBuffer );

	} );

	it( 'shrinks the internal builder pool when later batches have fewer results.', () => {

		const evaluator = new Evaluator();
		const a = makeBox( 0 );
		const b = makeBox( 0.25 );

		evaluator.evaluate(
			a,
			b,
			[ SUBTRACTION, INTERSECTION, ADDITION, ADDITION ],
			[ new Brush(), new Brush(), new Brush(), new Brush() ],
		);
		expect( evaluator.geometryBuilders ).toHaveLength( 4 );

		evaluator.evaluate( a, b, SUBTRACTION, new Brush() );
		expect( evaluator.geometryBuilders ).toHaveLength( 1 );

	} );

	it( 'keeps repeated batches at a stable retained buffer size.', () => {

		const evaluator = new Evaluator();
		const a = new Brush( new SphereGeometry( 1, 24, 24 ) );
		const b = new Brush( new SphereGeometry( 0.6, 24, 24 ) );
		b.position.set( 0.5, 0.5, 0.5 );
		a.updateMatrixWorld();
		b.updateMatrixWorld();

		const targets = [ new Brush(), new Brush(), new Brush(), new Brush() ];
		const operations = [ SUBTRACTION, INTERSECTION, ADDITION, SUBTRACTION ];

		const retainedSize = () => {

			let bytes = 0;
			for ( const builder of evaluator.geometryBuilders ) {

				for ( const key in builder.attributeData ) {

					bytes += builder.attributeData[ key ].array.buffer.byteLength;

				}

				for ( const group of builder.groupIndices ) {

					bytes += group.array.buffer.byteLength;

				}

			}

			return bytes;

		};

		for ( let i = 0; i < 5; i ++ ) {

			evaluator.evaluate( a, b, operations, targets );

		}

		const steadySize = retainedSize();
		for ( let i = 0; i < 100; i ++ ) {

			evaluator.evaluate( a, b, operations, targets );

		}

		expect( retainedSize() ).toBe( steadySize );

	} );

	it( 'releases high-water buffers when switching to a smaller workload.', () => {

		const evaluator = new Evaluator();

		const bigA = new Brush( new SphereGeometry( 1, 48, 48 ) );
		const bigB = new Brush( new SphereGeometry( 0.6, 48, 48 ) );
		bigB.position.set( 0.5, 0.5, 0.5 );
		bigA.updateMatrixWorld();
		bigB.updateMatrixWorld();

		evaluator.evaluate(
			bigA,
			bigB,
			[ SUBTRACTION, INTERSECTION, ADDITION, SUBTRACTION ],
			[ new Brush(), new Brush(), new Brush(), new Brush() ],
		);

		const retainedAfterLarge = ( () => {

			let bytes = 0;
			for ( const builder of evaluator.geometryBuilders ) {

				for ( const key in builder.attributeData ) {

					bytes += builder.attributeData[ key ].array.buffer.byteLength;

				}

			}

			return bytes;

		} )();

		// switch to a single, much smaller operation and run it repeatedly
		for ( let i = 0; i < 5; i ++ ) {

			evaluator.evaluate( makeBox( 0 ), makeBox( 0.25 ), SUBTRACTION, new Brush() );

		}

		let retainedAfterSmall = 0;
		for ( const builder of evaluator.geometryBuilders ) {

			for ( const key in builder.attributeData ) {

				retainedAfterSmall += builder.attributeData[ key ].array.buffer.byteLength;

			}

		}

		expect( retainedAfterSmall ).toBeLessThan( retainedAfterLarge );

	} );

	it( 'does not mutate previously returned material lists on a subsequent request.', () => {

		const evaluator = new Evaluator();
		const firstTarget = new Brush();
		evaluator.evaluate( makeBox( 0 ), makeBox( 0.25 ), SUBTRACTION, firstTarget );
		const firstMaterials = firstTarget.material.slice();

		// different request with different single-material brushes
		const otherMaterial = new MeshStandardMaterial();
		const a2 = new Brush( new BoxGeometry(), otherMaterial );
		a2.position.x = - 10;
		a2.updateMatrixWorld();
		const b2 = new Brush( new BoxGeometry(), otherMaterial );
		b2.position.x = 10;
		b2.updateMatrixWorld();
		evaluator.evaluate( a2, b2, INTERSECTION, new Brush() );

		expect( firstTarget.material ).toStrictEqual( firstMaterials );

	} );

} );

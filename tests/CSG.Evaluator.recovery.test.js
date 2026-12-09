import {
	ADDITION,
	Brush,
	Evaluator,
	INTERSECTION,
	SUBTRACTION,
} from '../src';
import { BoxGeometry } from 'three';

function makeIntersectingBoxes() {

	const a = new Brush( new BoxGeometry() );
	a.updateMatrixWorld();
	const b = new Brush( new BoxGeometry() );
	b.rotation.set( Math.PI / 4, 0, Math.PI / 4 );
	b.updateMatrixWorld();
	return [ a, b ];

}

describe( 'Evaluator failure recovery', () => {

	it( 'resets all builders when building a result throws.', () => {

		const evaluator = new Evaluator();
		const [ a, b ] = makeIntersectingBoxes();

		const target = new Brush();
		target.geometry.clearGroups = function () {

			throw new Error( 'forced build failure' );

		};

		expect( () => evaluator.evaluate( a, b, SUBTRACTION, target ) ).toThrow( 'forced build failure' );

		// no partial state may remain in the reusable builders
		for ( const builder of evaluator.geometryBuilders ) {

			expect( builder.forwardIndexMap.size ).toBe( 0 );
			expect( builder.invertedIndexMap.size ).toBe( 0 );
			expect( builder.groupIndices.length ).toBeLessThanOrEqual( 1 );
			for ( const key in builder.attributeData ) {

				expect( builder.attributeData[ key ].length ).toBe( 0 );

			}

		}

	} );

	it( 'stays fully usable after a failed single operation.', () => {

		const evaluator = new Evaluator();
		const [ a, b ] = makeIntersectingBoxes();

		const badTarget = new Brush();
		badTarget.geometry.clearGroups = function () {

			throw new Error( 'forced build failure' );

		};

		expect( () => evaluator.evaluate( a, b, SUBTRACTION, badTarget ) ).toThrow();

		const [ a2, b2 ] = makeIntersectingBoxes();
		const goodTarget = new Brush();
		expect( () => evaluator.evaluate( a2, b2, SUBTRACTION, goodTarget ) ).not.toThrow();
		expect( goodTarget.geometry.drawRange.count ).toBeGreaterThan( 0 );
		expect( goodTarget.geometry.groups.length ).toBeGreaterThan( 0 );

		let total = 0;
		for ( const group of goodTarget.geometry.groups ) {

			expect( group.count ).toBeGreaterThan( 0 );
			expect( group.start ).toBe( total );
			total += group.count;

		}

		expect( total ).toBe( goodTarget.geometry.drawRange.count );

	} );

	it( 'keeps subsequent batches consistent after a failure within a batch.', () => {

		const evaluator = new Evaluator();
		const [ a, b ] = makeIntersectingBoxes();

		const badTarget = new Brush();
		badTarget.geometry.clearGroups = function () {

			throw new Error( 'forced build failure' );

		};

		expect( () => evaluator.evaluate(
			a,
			b,
			[ SUBTRACTION, INTERSECTION, ADDITION ],
			[ new Brush(), badTarget, new Brush() ],
		) ).toThrow();

		const targets = [ new Brush(), new Brush(), new Brush() ];
		const [ a2, b2 ] = makeIntersectingBoxes();
		expect( () => evaluator.evaluate(
			a2,
			b2,
			[ SUBTRACTION, INTERSECTION, ADDITION ],
			targets,
		) ).not.toThrow();

		for ( const target of targets ) {

			let total = 0;
			for ( const group of target.geometry.groups ) {

				expect( group.count ).toBeGreaterThan( 0 );
				expect( group.start ).toBe( total );
				total += group.count;

			}

			expect( total ).toBe( target.geometry.drawRange.count );
			const vertexCount = target.geometry.attributes.position.count;
			for ( let i = 0; i < target.geometry.drawRange.count; i ++ ) {

				expect( target.geometry.index.array[ i ] ).toBeLessThan( vertexCount );

			}

		}

	} );

	it( 'reset() clears retained builder state.', () => {

		const evaluator = new Evaluator();
		const [ a, b ] = makeIntersectingBoxes();
		evaluator.evaluate(
			a,
			b,
			[ SUBTRACTION, INTERSECTION ],
			[ new Brush(), new Brush() ],
		);

		evaluator.reset();

		for ( const builder of evaluator.geometryBuilders ) {

			expect( builder.forwardIndexMap.size ).toBe( 0 );
			expect( builder.invertedIndexMap.size ).toBe( 0 );
			for ( const key in builder.attributeData ) {

				expect( builder.attributeData[ key ].length ).toBe( 0 );

			}

		}

		// the evaluator remains usable after reset
		const [ a2, b2 ] = makeIntersectingBoxes();
		const target = new Brush();
		expect( () => evaluator.evaluate( a2, b2, SUBTRACTION, target ) ).not.toThrow();
		expect( target.geometry.drawRange.count ).toBeGreaterThan( 0 );

	} );

} );
